#define _GNU_SOURCE

#include <errno.h>
#include <fcntl.h>
#include <glob.h>
#include <limits.h>
#include <linux/landlock.h>
#include <seccomp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <unistd.h>

#define INFRASTRUCTURE_ERROR 70
#define USAGE_ERROR 64
#define TESSDATA "/usr/share/tessdata"
#define SPANISH_DATA TESSDATA "/spa.traineddata"

static const char *const tools[] = {
    "/usr/bin/pdfinfo", "/usr/bin/pdftotext", "/usr/bin/pdfimages",
    "/usr/bin/pdftoppm", "/usr/bin/tesseract",
};

static char *const tool_env[] = {
    "LANG=C.UTF-8", "LC_ALL=C.UTF-8", "HOME=/nonexistent",
    "XDG_CACHE_HOME=/nonexistent", "OMP_THREAD_LIMIT=1", "OMP_NUM_THREADS=1",
    "TESSDATA_PREFIX=" TESSDATA, "PATH=/nonexistent", NULL,
};

static _Noreturn void fail(const char *reason)
{
    fprintf(stderr, "pdf-sandbox: %s\n", reason);
    exit(INFRASTRUCTURE_ERROR);
}

static unsigned long parse_limit(const char *input, unsigned long minimum,
                                 unsigned long maximum)
{
    for (const unsigned char *character = (const unsigned char *)input;
         *character != '\0'; character++) {
        if (*character < '0' || *character > '9')
            return 0;
    }
    char *end;
    errno = 0;
    unsigned long value = strtoul(input, &end, 10);
    if (errno != 0 || end == input || *end != '\0' ||
        value < minimum || value > maximum)
        return 0;
    return value;
}

static void limit(int resource, rlim_t maximum)
{
    const struct rlimit bounds = {maximum, maximum};
    if (setrlimit(resource, &bounds) < 0)
        fail("cannot impose process limits");
}

static void constrain_process(unsigned long memory_mb, unsigned long milliseconds)
{
    if (geteuid() == 0 || getuid() != geteuid() || getgid() != getegid())
        fail("an unprivileged identity is required");

    const pid_t parent = getppid();
    if (prctl(PR_SET_PDEATHSIG, SIGKILL) < 0 || getppid() != parent ||
        prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0 ||
        chdir("/") < 0 || syscall(SYS_close_range, 3U, UINT_MAX, 0U) < 0)
        fail("cannot isolate process context");

    limit(RLIMIT_AS, memory_mb * 1024UL * 1024UL);
    limit(RLIMIT_CPU, (milliseconds + 999UL) / 1000UL);
    limit(RLIMIT_CORE, 0);
    limit(RLIMIT_FSIZE, 0);
    limit(RLIMIT_NPROC, 0);
    limit(RLIMIT_NOFILE, 64);

    const struct itimerval timeout = {
        .it_value = {
            .tv_sec = (time_t)(milliseconds / 1000UL),
            .tv_usec = (suseconds_t)((milliseconds % 1000UL) * 1000UL),
        },
    };
    if (signal(SIGALRM, SIG_DFL) == SIG_ERR ||
        setitimer(ITIMER_REAL, &timeout, NULL) < 0)
        fail("cannot impose wall-clock timeout");
}

static void allow_path(int rules, const char *path, uint64_t access, int optional)
{
    const int descriptor = open(path, O_PATH | O_CLOEXEC);
    if (descriptor < 0) {
        if (optional && errno == ENOENT)
            return;
        fail("required PDF runtime file is unavailable");
    }
    const struct landlock_path_beneath_attr rule = {
        .allowed_access = access,
        .parent_fd = descriptor,
    };
    if (syscall(SYS_landlock_add_rule, rules, LANDLOCK_RULE_PATH_BENEATH,
                &rule, 0) < 0)
        fail("cannot grant directory or file access");
    close(descriptor);
}

static void constrain_filesystem(void)
{
    const long abi = syscall(SYS_landlock_create_ruleset, NULL, 0,
                             LANDLOCK_CREATE_RULESET_VERSION);
    if (abi < 3)
        fail("Landlock ABI 3 or newer is required");

    const struct landlock_ruleset_attr ruleset = {
        .handled_access_fs = LANDLOCK_ACCESS_FS_EXECUTE |
            LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR |
            LANDLOCK_ACCESS_FS_WRITE_FILE | LANDLOCK_ACCESS_FS_REMOVE_DIR |
            LANDLOCK_ACCESS_FS_REMOVE_FILE | LANDLOCK_ACCESS_FS_MAKE_CHAR |
            LANDLOCK_ACCESS_FS_MAKE_DIR | LANDLOCK_ACCESS_FS_MAKE_REG |
            LANDLOCK_ACCESS_FS_MAKE_SOCK | LANDLOCK_ACCESS_FS_MAKE_FIFO |
            LANDLOCK_ACCESS_FS_MAKE_BLOCK | LANDLOCK_ACCESS_FS_MAKE_SYM |
            LANDLOCK_ACCESS_FS_REFER | LANDLOCK_ACCESS_FS_TRUNCATE,
    };
    const int rules = (int)syscall(SYS_landlock_create_ruleset, &ruleset,
                                   sizeof(ruleset), 0);
    if (rules < 0)
        fail("cannot create the filesystem sandbox");

    const uint64_t read = LANDLOCK_ACCESS_FS_READ_FILE;
    const uint64_t list = read | LANDLOCK_ACCESS_FS_READ_DIR;
    const uint64_t execute = read | LANDLOCK_ACCESS_FS_EXECUTE;
    allow_path(rules, "/lib", read, 0);
    allow_path(rules, "/usr/lib", read, 0);
    allow_path(rules, "/etc/fonts", list, 0);
    allow_path(rules, "/usr/share/fontconfig", list, 1);
    allow_path(rules, "/usr/share/fonts", list, 0);
    allow_path(rules, "/var/cache/fontconfig", list, 1);
    allow_path(rules, "/usr/share/poppler", list, 1);
    allow_path(rules, "/dev/null", read, 0);
    allow_path(rules, SPANISH_DATA, read, 0);

    for (size_t i = 0; i < sizeof(tools) / sizeof(tools[0]); i++)
        allow_path(rules, tools[i], execute, 0);

    glob_t linker;
    if (glob("/lib/ld-musl-*.so.1", 0, NULL, &linker) != 0 ||
        linker.gl_pathc != 1)
        fail("musl interpreter is unavailable");
    allow_path(rules, linker.gl_pathv[0], execute, 0);
    globfree(&linker);

    if (syscall(SYS_landlock_restrict_self, rules, 0) < 0)
        fail("cannot activate filesystem isolation");
    close(rules);
}

static void allow_syscall(scmp_filter_ctx filter, const char *name)
{
    const int number = seccomp_syscall_resolve_name(name);
    if (number == __NR_SCMP_ERROR ||
        seccomp_rule_add(filter, SCMP_ACT_ALLOW, number, 0) < 0)
        fail("cannot configure the syscall filter");
}

static void allow_read_only_open(scmp_filter_ctx filter, const char *name,
                                 unsigned int flags_arg)
{
    const int number = seccomp_syscall_resolve_name(name);
    if (number == __NR_SCMP_ERROR)
        return; /* Some architectures expose only openat. */
    const uint64_t changes = O_ACCMODE | O_CREAT | O_TRUNC | O_APPEND |
                             (O_TMPFILE & ~O_DIRECTORY);
    const struct scmp_arg_cmp permission = SCMP_CMP(flags_arg, SCMP_CMP_MASKED_EQ,
                                                     changes, 0);
    if (seccomp_rule_add_array(filter, SCMP_ACT_ALLOW, number, 1, &permission) < 0)
        fail("cannot make filesystem opens read-only");
}

static void constrain_syscalls(void)
{
    // Process creation, sockets, IPC, io_uring, mounts and ptrace are absent.
    static const char *const allowed[] = {
        "access", "arch_prctl", "brk", "clock_gettime", "close", "dup", "dup2",
        "dup3", "execve", "exit", "exit_group", "faccessat", "faccessat2",
        "fcntl", "fstat", "fstat64", "futex", "futex_time64", "getcwd",
        "getdents64", "getegid", "geteuid", "getgid", "getpid", "getrandom",
        "getrlimit", "getrusage", "gettid", "getuid", "lseek", "madvise", "mmap",
        "mmap2", "mprotect", "mremap", "munmap", "newfstatat", "poll", "ppoll",
        "pread64", "read", "readlink", "readlinkat", "readv", "rseq",
        "rt_sigaction", "rt_sigprocmask", "rt_sigreturn", "sched_yield",
        "set_robust_list", "set_tid_address", "sigaltstack", "stat", "stat64",
        "statx", "sysinfo", "time", "uname", "write", "writev",
    };
    scmp_filter_ctx filter = seccomp_init(SCMP_ACT_ERRNO(EPERM));
    if (filter == NULL)
        fail("cannot create the syscall filter");

    for (size_t i = 0; i < sizeof(allowed) / sizeof(allowed[0]); i++)
        allow_syscall(filter, allowed[i]);

    allow_read_only_open(filter, "open", 1);
    allow_read_only_open(filter, "openat", 2);
    if (seccomp_rule_add(filter, SCMP_ACT_ALLOW, SCMP_SYS(prlimit64), 2,
            SCMP_A0(SCMP_CMP_EQ, 0), SCMP_A2(SCMP_CMP_EQ, 0)) < 0 ||
        seccomp_rule_add(filter, SCMP_ACT_ALLOW, SCMP_SYS(sched_getaffinity), 1,
            SCMP_A0(SCMP_CMP_EQ, 0)) < 0 ||
        seccomp_load(filter) < 0)
        fail("cannot activate syscall isolation");
    seccomp_release(filter);
}

static int deny_access_to(const char *path, int flags)
{
    const int descriptor = open(path, flags | O_CLOEXEC);
    if (descriptor >= 0) {
        close(descriptor);
        return 0;
    }
    return errno == EACCES || errno == EPERM;
}

static _Noreturn void verify_sandbox(unsigned long memory_mb,
                                     unsigned long milliseconds)
{
    const int network = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    const int inet_denied = network < 0 && errno == EPERM;
    if (network >= 0)
        close(network);
    const int local = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    const int unix_denied = local < 0 && errno == EPERM;
    if (local >= 0)
        close(local);
    const pid_t child = fork();
    if (child == 0)
        _exit(INFRASTRUCTURE_ERROR);
    const int fork_denied = child < 0 && errno == EPERM;

    struct rlimit address_space;
    struct rlimit cpu;
    if (!inet_denied || !unix_denied || !fork_denied ||
        !deny_access_to("/etc/passwd", O_RDONLY) ||
        !deny_access_to("/proc/self/environ", O_RDONLY) ||
        !deny_access_to("/dev/null", O_WRONLY) ||
        getrlimit(RLIMIT_AS, &address_space) < 0 ||
        address_space.rlim_cur != memory_mb * 1024UL * 1024UL ||
        address_space.rlim_cur != address_space.rlim_max ||
        getrlimit(RLIMIT_CPU, &cpu) < 0 ||
        cpu.rlim_cur != (milliseconds + 999UL) / 1000UL ||
        cpu.rlim_cur != cpu.rlim_max)
        fail("a sandbox enforcement check failed");

    const int data = open(SPANISH_DATA, O_RDONLY | O_CLOEXEC);
    if (data < 0)
        fail("Spanish OCR data are unavailable");
    close(data);
    puts("pdf-sandbox: ready");
    exit(EXIT_SUCCESS);
}

static _Noreturn void launch(const char *path, char *const arguments[])
{
    execve(path, arguments, tool_env);
    fail("cannot execute the PDF runtime");
}

int main(int argc, char *argv[])
{
    if (argc < 4 || argc > 5)
        return USAGE_ERROR;
    const char *command = argv[1];
    const unsigned long memory_mb = parse_limit(argv[2], 64, 512);
    const unsigned long milliseconds = parse_limit(argv[3], 1, 120000);
    const int raster = strcmp(command, "raster") == 0;
    if (!memory_mb || !milliseconds || (raster ? argc != 5 ||
        !parse_limit(argv[4], 1, 500) : argc != 4))
        return USAGE_ERROR;

    constrain_process(memory_mb, milliseconds);
    constrain_filesystem();
    constrain_syscalls();

    if (strcmp(command, "check") == 0)
        verify_sandbox(memory_mb, milliseconds);
    if (strcmp(command, "version") == 0)
        launch(tools[0], (char *[]){ "pdfinfo", "-v", NULL });
    if (strcmp(command, "ocr-version") == 0)
        launch(tools[4], (char *[]){ "tesseract", "--version", NULL });
    if (strcmp(command, "inspect") == 0)
        launch(tools[0], (char *[]){ "pdfinfo", "-", NULL });
    if (strcmp(command, "extract") == 0)
        launch(tools[1], (char *[]){ "pdftotext", "-enc", "UTF-8", "-eol",
                                   "unix", "-", "-", NULL });
    if (strcmp(command, "images") == 0)
        launch(tools[2], (char *[]){ "pdfimages", "-list", "-", NULL });
    if (raster)
        launch(tools[3], (char *[]){ "pdftoppm", "-f", argv[4], "-l", argv[4],
                                   "-scale-to", "2200", "-gray", "-singlefile",
                                   "-", NULL });
    if (strcmp(command, "ocr") == 0)
        launch(tools[4], (char *[]){ "tesseract", "stdin", "stdout", "-l", "spa",
                                   "--psm", "3", "--dpi", "200", NULL });
    return USAGE_ERROR;
}
