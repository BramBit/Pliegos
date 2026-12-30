import { setTimeout as delay } from 'node:timers/promises';
import { Injectable, Logger } from '@nestjs/common';
import { Pool, PoolClient, QueryResult } from 'pg';
import { z } from 'zod';
import {
  OpportunityRepositoryPort,
  OpportunitySyncWork,
  SyncState,
} from '../../../domain/ports/opportunity.repository.port';
import { Opportunity } from '../../../domain/entities/opportunity.entity';
import {
  OpportunityId,
  asOpportunityId,
} from '../../../../shared/domain/typed-id';
import {
  OpportunityFilters,
  PagedOpportunitiesResult,
} from '../../../domain/value-objects/opportunity-filters';
import { Analysis } from '../../../domain/value-objects/opportunity.value-objects';
import {
  canonicalizeDepartment,
  getDepartmentSearchTerms,
} from '../../../../shared/domain/colombian-departments';
import { PgAdvisoryLock } from '../../../../shared/infrastructure/persistence/pg-advisory-lock';

export class OpportunityLockBusyError extends Error {
  constructor(public readonly opportunityId: OpportunityId) {
    super(`Advisory lock busy for opportunity ${opportunityId}; will retry`);
    this.name = 'OpportunityLockBusyError';
  }
}

export interface OpportunityRow {
  id: string;
  title: string;
  description: string;
  contracting_entity_name: string;
  contracting_entity_tax_id: string;
  city: string | null;
  department: string | null;
  department_raw?: string | null;
  amount: string | number;
  amount_known: boolean;
  currency: string;
  contract_type: string;
  procurement_modality: string;
  is_competitive: boolean;
  category_code: string | null;
  published_at: Date;
  last_published_at: Date | null;
  closing_date: Date | null;
  is_open_for_submission: boolean;
  status: string;
  source_status?: string | null;
  source_name: string;
  source_external_id: string;
  source_human_reference: string;
  source_original_url: string;
  analysis: unknown;
  change_history: unknown;
}

const storedDate = z
  .union([z.date(), z.string()])
  .transform((value) => new Date(value))
  .pipe(z.date());
const storedAnalysis = z.looseObject({
  summary: z
    .string()
    .nullish()
    .transform((summary) => summary || null),
  summaryStatus: z
    .enum(['pending', 'ready', 'fallback', 'unavailable'])
    .optional(),
  requirements: z.array(
    z.looseObject({
      text: z.string(),
      type: z.enum(['technical', 'financial', 'legal']),
    }),
  ),
  embeddingGeneratedAt: storedDate.nullable(),
  contentHash: z.string().optional(),
});
const storedChanges = z.array(
  z.looseObject({
    field: z.string(),
    previousValue: z.string(),
    newValue: z.string(),
    detectedAt: storedDate,
    material: z.boolean().optional(),
  }),
);
const storedStatus = z.enum([
  'Draft',
  'Published',
  'Amended',
  'Closed',
  'Awarded',
  'Cancelled',
  'Unknown',
]);

function decodeJson(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

const UPSERT_OPPORTUNITY_SQL = `
  INSERT INTO opportunities (
    id, title, description, contracting_entity_name, contracting_entity_tax_id, city, department, department_raw,
    amount, amount_known, currency, contract_type, procurement_modality, is_competitive, category_code,
    published_at, last_published_at, closing_date, is_open_for_submission, status, source_status,
    source_name, source_external_id, source_human_reference, source_original_url,
    analysis, change_history, updated_at
  ) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, CURRENT_TIMESTAMP
  )
  ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title,
    description = EXCLUDED.description,
    contracting_entity_name = EXCLUDED.contracting_entity_name,
    contracting_entity_tax_id = EXCLUDED.contracting_entity_tax_id,
    city = EXCLUDED.city,
    department = EXCLUDED.department,
    department_raw = COALESCE(EXCLUDED.department_raw, opportunities.department_raw),
    amount = EXCLUDED.amount,
    amount_known = EXCLUDED.amount_known,
    currency = EXCLUDED.currency,
    contract_type = EXCLUDED.contract_type,
    procurement_modality = EXCLUDED.procurement_modality,
    is_competitive = EXCLUDED.is_competitive,
    category_code = EXCLUDED.category_code,
    published_at = EXCLUDED.published_at,
    last_published_at = EXCLUDED.last_published_at,
    closing_date = EXCLUDED.closing_date,
    is_open_for_submission = EXCLUDED.is_open_for_submission,
    status = EXCLUDED.status,
    source_status = COALESCE(EXCLUDED.source_status, opportunities.source_status),
    source_name = EXCLUDED.source_name,
    source_external_id = EXCLUDED.source_external_id,
    source_human_reference = EXCLUDED.source_human_reference,
    source_original_url = EXCLUDED.source_original_url,
    analysis = CASE WHEN $28 THEN opportunities.analysis
                    ELSE COALESCE(EXCLUDED.analysis, opportunities.analysis) END,
    change_history = EXCLUDED.change_history,
    updated_at = CURRENT_TIMESTAMP;
`;

@Injectable()
export class PostgresOpportunityRepository
  implements OpportunityRepositoryPort
{
  private readonly logger = new Logger(PostgresOpportunityRepository.name);

  constructor(private readonly pool: Pool) {}

  async withSyncLock<T>(work: () => Promise<T>): Promise<T> {
    while (true) {
      const lock = await PgAdvisoryLock.withLock(
        this.pool,
        'secop:opportunity-sync',
        work,
        this.logger,
        false,
      );
      if (lock.executed) return lock.result;
      // Release the pooled connection between attempts so another sync can finish.
      await delay(100);
    }
  }

  async save(opportunity: Opportunity): Promise<void> {
    await this.pool.query(UPSERT_OPPORTUNITY_SQL, [
      ...this.toRowValues(opportunity),
      false,
    ]);
  }

  async saveMany(
    opportunities: Opportunity[],
    syncWork?: OpportunitySyncWork,
  ): Promise<void> {
    if (opportunities.length === 0) return;

    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');
      let generation: string | undefined;
      // Take the generation lock before opportunity writes, as refresh publication does.
      if (
        syncWork &&
        (syncWork.refreshRecommendations ||
          syncWork.indexOpportunityIds.length > 0)
      ) {
        const {
          rows: [state],
        } = await client.query<{ generation: string }>(
          `UPDATE recommendation_invalidation
           SET generation = generation + 1,
               refresh_requested = CASE WHEN $1 THEN generation + 1 ELSE refresh_requested END
           WHERE singleton
           RETURNING generation`,
          [syncWork.refreshRecommendations],
        );
        if (!state)
          throw new Error('Missing recommendation invalidation state');
        generation = state.generation;
      }
      for (const opportunity of opportunities) {
        await client.query(UPSERT_OPPORTUNITY_SQL, [
          ...this.toRowValues(opportunity),
          syncWork !== undefined,
        ]);
      }
      if (generation && syncWork && syncWork.indexOpportunityIds.length > 0) {
        await client.query(
          `INSERT INTO recommendation_pending_index (opportunity_id, generation)
           SELECT id, $2::bigint FROM unnest($1::text[]) AS pending(id)
           ON CONFLICT (opportunity_id) DO UPDATE SET generation = EXCLUDED.generation`,
          [syncWork.indexOpportunityIds, generation],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async saveAnalysis(id: OpportunityId, analysis: Analysis): Promise<void> {
    await this.pool.query(
      'UPDATE opportunities SET analysis = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
      [id, JSON.stringify(analysis)],
    );
  }

  async withAnalysisLock<T>(
    id: OpportunityId,
    work: () => Promise<T>,
  ): Promise<T> {
    const client: PoolClient = await this.pool.connect();
    let acquired = false;
    try {
      const lockRes = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
        [id],
      );
      acquired = Boolean(lockRes.rows[0]?.locked);
      if (!acquired) {
        throw new OpportunityLockBusyError(id);
      }
      return await work();
    } finally {
      if (acquired) {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [id]);
      }
      client.release();
    }
  }

  private toRowValues(opportunity: Opportunity): unknown[] {
    return [
      opportunity.id,
      opportunity.title,
      opportunity.description,
      opportunity.contractingEntity.name,
      opportunity.contractingEntity.taxId,
      opportunity.location.city,
      opportunity.location.department,
      opportunity.location.departmentRaw ?? opportunity.location.department,
      opportunity.amount.amount,
      opportunity.amountKnown,
      opportunity.amount.currency,
      opportunity.contractType,
      opportunity.procurementModality,
      opportunity.isCompetitive,
      opportunity.categoryCode,
      opportunity.publishedAt,
      opportunity.lastPublishedAt,
      opportunity.closingDate,
      opportunity.isOpenForSubmission,
      opportunity.status,
      opportunity.sourceStatus ?? null,
      opportunity.source.sourceName,
      opportunity.source.externalId,
      opportunity.source.humanReference,
      opportunity.source.originalUrl,
      opportunity.analysis ? JSON.stringify(opportunity.analysis) : null,
      JSON.stringify(opportunity.changeHistory ?? []),
    ];
  }

  async findById(id: OpportunityId): Promise<Opportunity | null> {
    const res: QueryResult<OpportunityRow> = await this.pool.query(
      'SELECT * FROM opportunities WHERE id = $1',
      [id],
    );

    if (res.rows.length === 0) return null;
    return this.mapRowToEntity(res.rows[0]);
  }

  async findByExternalId(externalId: string): Promise<Opportunity | null> {
    const res: QueryResult<OpportunityRow> = await this.pool.query(
      'SELECT * FROM opportunities WHERE source_external_id = $1',
      [externalId],
    );

    if (res.rows.length === 0) return null;
    return this.mapRowToEntity(res.rows[0]);
  }

  async findByExternalIds(externalIds: string[]): Promise<Opportunity[]> {
    if (externalIds.length === 0) return [];

    const res: QueryResult<OpportunityRow> = await this.pool.query(
      'SELECT * FROM opportunities WHERE source_external_id = ANY($1::text[])',
      [externalIds],
    );

    return res.rows.map((row) => this.mapRowToEntity(row));
  }

  async getSyncState(source: string): Promise<SyncState | null> {
    const res = await this.pool.query<{
      source: string;
      last_success_at: Date | null;
      watermark: Date | null;
    }>(
      'SELECT source, last_success_at, watermark FROM sync_state WHERE source = $1',
      [source],
    );

    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    return {
      source: row.source,
      lastSuccessAt: row.last_success_at ? new Date(row.last_success_at) : null,
      watermark: row.watermark ? new Date(row.watermark) : null,
    };
  }

  async saveSyncState(
    source: string,
    state: { lastSuccessAt: Date; watermark: Date | null },
  ): Promise<void> {
    await this.pool.query(
      `
      INSERT INTO sync_state (source, last_success_at, watermark)
      VALUES ($1, $2, $3)
      ON CONFLICT (source) DO UPDATE SET
        last_success_at = EXCLUDED.last_success_at,
        watermark = COALESCE(
          GREATEST(EXCLUDED.watermark, sync_state.watermark),
          EXCLUDED.watermark,
          sync_state.watermark
        );
      `,
      [source, state.lastSuccessAt, state.watermark],
    );
  }

  private buildWhereClauses(
    filters: OpportunityFilters,
    params: unknown[],
  ): string[] {
    const where: string[] = [];

    if (filters.categoryCode && filters.categoryCode.trim() !== '') {
      const rawPrefix = filters.categoryCode.trim();
      const strippedPrefix = rawPrefix.replace(/^v1\./i, '');
      params.push(`${rawPrefix}%`, `${strippedPrefix}%`);
      where.push(
        `(category_code LIKE $${params.length - 1} OR category_code LIKE $${params.length})`,
      );
    }

    if (filters.department && filters.department.trim() !== '') {
      const canonical = canonicalizeDepartment(filters.department.trim());
      params.push(canonical ?? filters.department.trim());
      where.push(`department = $${params.length}`);
    }

    if (filters.contractType && filters.contractType.trim() !== '') {
      params.push(filters.contractType.trim());
      where.push(`contract_type = $${params.length}`);
    }

    if (filters.modality && filters.modality.trim() !== '') {
      params.push(filters.modality.trim());
      where.push(`LOWER(procurement_modality) = LOWER($${params.length})`);
    }

    if (filters.status && filters.status.trim() !== '') {
      params.push(filters.status.trim());
      where.push(`status = $${params.length}`);
    }

    if (
      filters.closingAfter instanceof Date &&
      !isNaN(filters.closingAfter.getTime())
    ) {
      params.push(filters.closingAfter);
      where.push(`closing_date >= $${params.length}`);
    }

    if (
      filters.closingBefore instanceof Date &&
      !isNaN(filters.closingBefore.getTime())
    ) {
      params.push(filters.closingBefore);
      where.push(`closing_date <= $${params.length}`);
    }

    if (
      typeof filters.amountMin === 'number' &&
      Number.isFinite(filters.amountMin)
    ) {
      params.push(filters.amountMin);
      where.push(`amount >= $${params.length}`);
    }

    if (
      typeof filters.amountMax === 'number' &&
      Number.isFinite(filters.amountMax)
    ) {
      params.push(filters.amountMax);
      where.push(`amount <= $${params.length}`);
    }

    if (filters.actionableOnly) {
      where.push(`status IN ('Published', 'Amended')`);
      where.push('(closing_date IS NULL OR closing_date >= NOW())');
    } else {
      if (filters.onlyCompetitive) {
        where.push(`is_competitive = TRUE`);
      }
      if (filters.onlyOpen) {
        where.push(`status IN ('Published', 'Amended')`);
        where.push('(closing_date IS NULL OR closing_date >= NOW())');
      }
    }

    return where;
  }

  private buildOrderBySql(filters: OpportunityFilters): string {
    const dir = filters.order === 'asc' ? 'ASC' : 'DESC';
    switch (filters.sort) {
      case 'closingDate':
        return `closing_date ${dir} NULLS LAST, id ASC`;
      case 'amount':
        return `amount ${dir}, id ASC`;
      case 'publishedAt':
      default:
        return `published_at ${dir}, id ASC`;
    }
  }

  async findByFilters(filters: OpportunityFilters): Promise<Opportunity[]> {
    const params: unknown[] = [];
    const where = this.buildWhereClauses(filters, params);
    const orderBy = this.buildOrderBySql(filters);
    const limit = Math.min(
      Math.max(Math.trunc(filters.pageSize ?? filters.limit ?? 100), 1),
      1000,
    );

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const query = `SELECT * FROM opportunities ${whereSql} ORDER BY ${orderBy} LIMIT ${limit};`;

    const res: QueryResult<OpportunityRow> = await this.pool.query(
      query,
      params,
    );
    return res.rows.map((row) => this.mapRowToEntity(row));
  }

  async findPaged(
    filters: OpportunityFilters,
  ): Promise<PagedOpportunitiesResult> {
    const page = Math.max(1, Math.trunc(filters.page ?? 1));
    const pageSize = Math.min(
      Math.max(1, Math.trunc(filters.pageSize ?? filters.limit ?? 20)),
      50,
    );
    const offset = (page - 1) * pageSize;

    const params: unknown[] = [];
    let nowExpr = 'NOW()';
    if (filters.now instanceof Date && !isNaN(filters.now.getTime())) {
      params.push(filters.now);
      nowExpr = `$${params.length}::timestamptz`;
    }

    // Step 2: HARD exclusions, always applied
    const where: string[] = [
      `is_competitive = TRUE`,
      `(status IN ('Published', 'Amended') OR (status = 'Unknown' AND (closing_date >= ${nowExpr} OR published_at >= ${nowExpr} - INTERVAL '30 days')))`,
      `(closing_date IS NULL OR closing_date >= ${nowExpr})`,
    ];

    if (filters.contractType && filters.contractType.trim() !== '') {
      params.push(filters.contractType.trim());
      where.push(`contract_type = $${params.length}`);
    }

    if (filters.modality && filters.modality.trim() !== '') {
      params.push(filters.modality.trim());
      where.push(`LOWER(procurement_modality) = LOWER($${params.length})`);
    }

    if (filters.status && filters.status.trim() !== '') {
      params.push(filters.status.trim());
      where.push(`status = $${params.length}`);
    }

    // Step 3: User criteria (P8.1 in SQL)
    const mismatches: string[] = [];
    const unknowns: string[] = [];
    const missingElements: string[] = [];

    // Criterion A: amount
    if (filters.amountMin !== undefined || filters.amountMax !== undefined) {
      unknowns.push('(amount_known = false)');
      missingElements.push("CASE WHEN amount_known = false THEN 'amount' END");
      const amountConds: string[] = [];
      if (
        typeof filters.amountMin === 'number' &&
        Number.isFinite(filters.amountMin)
      ) {
        params.push(filters.amountMin);
        amountConds.push(`amount < $${params.length}`);
      }
      if (
        typeof filters.amountMax === 'number' &&
        Number.isFinite(filters.amountMax)
      ) {
        params.push(filters.amountMax);
        amountConds.push(`amount > $${params.length}`);
      }
      if (amountConds.length > 0) {
        mismatches.push(
          `(amount_known = true AND (${amountConds.join(' OR ')}))`,
        );
      }
    }

    // Criterion B: department
    const rawDepts =
      filters.departments ?? (filters.department ? [filters.department] : []);
    const deptTerms = new Set<string>();
    for (const d of rawDepts) {
      if (!d || d.trim() === '') continue;
      const terms = getDepartmentSearchTerms(d);
      for (const t of terms) deptTerms.add(t);
    }
    if (deptTerms.size > 0) {
      params.push(Array.from(deptTerms));
      const deptIdx = params.length;
      const deptUnknown = `(department IS NULL OR btrim(department) = '')`;
      const deptMatchCond = `(lower(department) = ANY($${deptIdx}::text[]) OR replace(translate(lower(department), 'áéíóúÁÉÍÓÚ', 'aeiouaeiou'), '.', '') = ANY($${deptIdx}::text[]))`;
      const deptMismatch = `(department IS NOT NULL AND btrim(department) != '' AND NOT ${deptMatchCond})`;
      unknowns.push(deptUnknown);
      mismatches.push(deptMismatch);
      missingElements.push(`CASE WHEN ${deptUnknown} THEN 'department' END`);
    }

    // Criterion C: category
    const rawPrefixes =
      filters.categoryPrefixes ??
      (filters.categoryPrefix
        ? [filters.categoryPrefix]
        : filters.categoryCode
          ? [filters.categoryCode]
          : []);
    const cleanPrefixes = rawPrefixes
      .map((p) => p.trim().replace(/^v1\./i, ''))
      .filter((p) => p.length > 0);

    if (cleanPrefixes.length > 0) {
      const catUnknown = `(category_code IS NULL OR btrim(category_code) = '' OR upper(category_code) = 'UNSPECIFIED' OR category_code ~ '^0+$')`;
      unknowns.push(catUnknown);
      missingElements.push(`CASE WHEN ${catUnknown} THEN 'category' END`);

      const likeConds: string[] = [];
      for (const p of cleanPrefixes) {
        params.push(`${p}%`);
        likeConds.push(
          `regexp_replace(category_code, '^V1\\.', '', 'i') LIKE $${params.length}`,
        );
      }
      const catMismatch = `(category_code IS NOT NULL AND btrim(category_code) != '' AND upper(category_code) != 'UNSPECIFIED' AND category_code !~ '^0+$' AND NOT (${likeConds.join(' OR ')}))`;
      mismatches.push(catMismatch);
    }

    // Criterion D: closing
    const closingConds: string[] = [];
    if (
      filters.closingAfter instanceof Date &&
      !isNaN(filters.closingAfter.getTime())
    ) {
      params.push(filters.closingAfter);
      closingConds.push(`closing_date < $${params.length}`);
    }
    if (
      filters.closingBefore instanceof Date &&
      !isNaN(filters.closingBefore.getTime())
    ) {
      params.push(filters.closingBefore);
      closingConds.push(`closing_date > $${params.length}`);
    }
    if (closingConds.length > 0) {
      const closingUnknown = `(closing_date IS NULL)`;
      unknowns.push(closingUnknown);
      missingElements.push(`CASE WHEN ${closingUnknown} THEN 'closing' END`);
      const closingMismatch = `(closing_date IS NOT NULL AND (${closingConds.join(' OR ')}))`;
      mismatches.push(closingMismatch);
    }

    // Tier expressions
    let tierSql = '1';
    let missingSql = "'{}'::text[]";
    let anyMismatch: string | null = null;

    if (mismatches.length > 0 || unknowns.length > 0) {
      anyMismatch =
        mismatches.length > 0 ? `(${mismatches.join(' OR ')})` : 'FALSE';
      const anyUnknown =
        unknowns.length > 0 ? `(${unknowns.join(' OR ')})` : 'FALSE';
      tierSql = `(CASE WHEN ${anyMismatch} THEN 3 WHEN ${anyUnknown} THEN 2 ELSE 1 END)`;
      if (missingElements.length > 0) {
        missingSql = `ARRAY_REMOVE(ARRAY[${missingElements.join(', ')}], NULL)`;
      }
    }

    if (anyMismatch && !filters.includeMismatches) {
      where.push(`NOT (${anyMismatch})`);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const orderBy = this.buildOrderBySql(filters);

    params.push(pageSize, offset);
    const limitIdx = params.length - 1;
    const offsetIdx = params.length;

    const query = `
      SELECT 
        *,
        ${tierSql} AS match_tier,
        ${missingSql} AS missing_criteria,
        CASE WHEN status = 'Unknown' THEN 'unconfirmed' ELSE 'confirmed' END AS status_confidence,
        COUNT(*) OVER() AS total_count,
        COUNT(*) FILTER (WHERE (${tierSql}) = 1) OVER() AS tier_1_count,
        COUNT(*) FILTER (WHERE (${tierSql}) = 2) OVER() AS tier_2_count,
        COUNT(*) FILTER (WHERE (${tierSql}) = 3) OVER() AS tier_3_count
      FROM opportunities
      ${whereSql}
      ORDER BY match_tier ASC, ${orderBy}
      LIMIT $${limitIdx} OFFSET $${offsetIdx};
    `;

    const res: QueryResult<
      OpportunityRow & {
        match_tier: number | string;
        missing_criteria: string[] | null;
        status_confidence: string;
        total_count: string | number;
        tier_1_count: string | number;
        tier_2_count: string | number;
        tier_3_count: string | number;
      }
    > = await this.pool.query(query, params);

    let total = res.rows.length > 0 ? Number(res.rows[0].total_count) : 0;
    let tier1Count = res.rows.length > 0 ? Number(res.rows[0].tier_1_count) : 0;
    let tier2Count = res.rows.length > 0 ? Number(res.rows[0].tier_2_count) : 0;
    let tier3Count = res.rows.length > 0 ? Number(res.rows[0].tier_3_count) : 0;

    if (res.rows.length === 0 && offset > 0) {
      const countParams = params.slice(0, params.length - 2);
      const countRes = await this.pool.query<{
        total_count: string | number;
        tier_1_count: string | number;
        tier_2_count: string | number;
        tier_3_count: string | number;
      }>(
        `SELECT 
           COUNT(*) AS total_count,
           COUNT(*) FILTER (WHERE (${tierSql}) = 1) AS tier_1_count,
           COUNT(*) FILTER (WHERE (${tierSql}) = 2) AS tier_2_count,
           COUNT(*) FILTER (WHERE (${tierSql}) = 3) AS tier_3_count
         FROM opportunities ${whereSql};`,
        countParams,
      );
      if (countRes.rows.length > 0) {
        total = Number(countRes.rows[0].total_count);
        tier1Count = Number(countRes.rows[0].tier_1_count);
        tier2Count = Number(countRes.rows[0].tier_2_count);
        tier3Count = Number(countRes.rows[0].tier_3_count);
      }
    }

    return {
      items: res.rows.map((row) => ({
        ...this.mapRowToEntity(row),
        matchTier: Number(row.match_tier) as 1 | 2 | 3,
        missingCriteria: (row.missing_criteria ?? []) as Array<
          'amount' | 'department' | 'category' | 'closing'
        >,
        statusConfidence: (row.status_confidence ?? 'confirmed') as
          | 'confirmed'
          | 'unconfirmed',
      })),
      total,
      page,
      pageSize,
      tierCounts: {
        1: tier1Count,
        2: tier2Count,
        3: tier3Count,
      },
    };
  }

  private mapRowToEntity(row: OpportunityRow): Opportunity {
    const analysisRaw = decodeJson(row.analysis);
    const changeHistoryRaw = decodeJson(row.change_history);
    const publishedAt = new Date(row.published_at);

    return {
      id: asOpportunityId(row.id),
      title: row.title,
      description: row.description ?? '',
      contractingEntity: {
        name: row.contracting_entity_name,
        taxId: row.contracting_entity_tax_id,
      },
      location: {
        city: row.city,
        department: row.department,
        departmentRaw: row.department_raw ?? row.department,
      },
      amount: {
        amount: parseFloat(row.amount.toString()),
        currency: 'COP',
      },
      amountKnown: row.amount_known ?? true,
      contractType: row.contract_type,
      procurementModality: row.procurement_modality,
      isCompetitive: row.is_competitive ?? true,
      categoryCode: row.category_code ?? null,
      publishedAt,
      lastPublishedAt: row.last_published_at
        ? new Date(row.last_published_at)
        : publishedAt,
      closingDate: row.closing_date ? new Date(row.closing_date) : null,
      isOpenForSubmission:
        (row.status === 'Published' || row.status === 'Amended') &&
        (row.closing_date === null ||
          new Date(row.closing_date).getTime() >= Date.now()),
      status: storedStatus.safeParse(row.status).data ?? 'Unknown',
      sourceStatus: row.source_status ?? null,
      source: {
        sourceName: 'SECOP',
        externalId: row.source_external_id,
        humanReference: row.source_human_reference,
        originalUrl: row.source_original_url,
      },
      analysis: analysisRaw == null ? null : storedAnalysis.parse(analysisRaw),
      changeHistory: Array.isArray(changeHistoryRaw)
        ? storedChanges.parse(changeHistoryRaw)
        : [],
    };
  }
}
