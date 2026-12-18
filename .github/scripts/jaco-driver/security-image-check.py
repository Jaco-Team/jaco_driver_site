#!/usr/bin/env python3
"""Isolated PR image checks. No publication, real configuration or raw logs."""
import argparse
import base64
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time


IMAGE = "jaco-security-ci:local"
CONTAINER = "jaco-security-image-check"
SCANNER_CONTAINER = "jaco-security-trivy-check"
TRIVY = "aquasec/trivy:0.74.0@sha256:ee940acbf1f58ebadb42d01434ce4609530bf1b52536afbd1eee66cd7123c5c9"
# One bounded attempt per official source. A stalled mirror must not
# consume the archive analysis budget. https://trivy.dev/docs/latest/configuration/db/
DB_SOURCES = (
    ("ghcr", "ghcr.io/aquasecurity/trivy-db:2"),
    ("ecr", "public.ecr.aws/aquasecurity/trivy-db:2"),
    ("gcr_mirror", "mirror.gcr.io/aquasec/trivy-db:2"),
)
DB_RETRYABLE = {"network", "registry_rate_limit", "registry_unavailable", "deadline_exceeded"}
VERSIONS = {
    "backend": {"perl-base": "5.36.0-7+deb12u4", "libpcre2-8-0": "10.42-1+deb12u2", "league/commonmark": "2.10.2"},
    "frontend": {"zlib": "1.4-r0", "follow-redirects": "1.16.3"},
}
TARGETS = {
    "backend": {
        "perl-base": {"CVE-2026-13221", "CVE-2026-42496", "CVE-2026-8376", "CVE-2026-42497", "CVE-2026-48962", "CVE-2026-57432", "CVE-2026-57433"},
        "libpcre2-8-0": {"CVE-2026-103111"},
        "league/commonmark": {"GHSA-3q6v-r5mr-hxv8"},
        "github.com/getkin/kin-openapi": {"GHSA-r277-6w6q-xmqw", "CVE-2026-100349", "CVE-2026-100352", "CVE-2026-100353", "CVE-2026-100354", "CVE-2026-76905", "CVE-2026-77354", "CVE-2026-97394"},
        "stdlib": {"CVE-2026-78667", "CVE-2026-78669", "CVE-2026-97031"},
        "golang.org/x/net": {"CVE-2026-78669"},
        "golang.org/x/crypto": {"CVE-2026-56854"},
        "golang.org/x/text": {"CVE-2026-56851"},
        "google.golang.org/grpc": {"CVE-2026-84304", "CVE-2026-84445", "GHSA-hrxh-6v49-42gf"},
    },
    "frontend": {
        "zlib": {"CVE-2026-85091", "CVE-2026-4738"},
        "follow-redirects": {"CVE-2026-116689", "GHSA-mrwp-f3q8-3g9p"},
    },
}
TOKEN = re.compile(r"(?:@[A-Za-z0-9][A-Za-z0-9._-]*/)?[A-Za-z0-9][A-Za-z0-9._+/-]*(?::[A-Za-z0-9][A-Za-z0-9._+-]*)?")
VERSION = re.compile(r"(?:[vV]?\d[A-Za-z0-9.+_:~*-]*(?:, *[vV]?\d[A-Za-z0-9.+_:~*-]*)*|unknown|\(devel\))")
ADVISORY = re.compile(r"(?:CVE-\d{4}-\d{4,}|GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}|(?:RUSTSEC|GO)-\d{4}-\d{4,}|(?:DLA|DSA)-\d+-\d+|TEMP-[A-F0-9]+-[A-F0-9]+)")


class Stop(Exception):
    def __init__(self, code, diagnostic=None):
        super().__init__(code)
        self.diagnostic = diagnostic


def need(condition, code):
    if not condition:
        raise Stop(code)


ACTIONS = frozenset({
    "image_user", "image_id", "runtime_start", "runtime_user", "runtime_health",
    "php_version", "debian_packages", "commonmark_version", "backend_smoke",
    "node_version", "alpine_zlib", "follow_redirects_version", "frontend_smoke", "image_save", "scanner_pull",
    "scanner_db", "scanner_run", "cleanup_runtime", "cleanup_scanner", "cleanup_image",
})


def error_class(stdout, stderr, returncode):
    # Match only fixed categories. Never copy matched text, URLs or paths.
    output = (stderr + b"\n" + stdout).lower()
    for category, markers in (
        ("read_only_filesystem", (b"read-only file system", b"read only file system")),
        ("permission_denied", (b"permission denied", b"operation not permitted")),
        ("out_of_memory_reported", (b"out of memory", b"out-of-memory", b"oomkilled")),
        ("disk_full", (b"no space left on device",)),
        ("registry_auth", (b"unauthorized", b"authentication required", b"denied: requested access")),
        ("registry_rate_limit", (b"toomanyrequests", b"too many requests", b"rate limit", b"429 too many")),
        ("invalid_option", (b"unknown flag", b"unknown option", b"unrecognized option", b"flag provided but not defined")),
        ("tls_certificate", (b"x509:", b"certificate verify failed")),
        ("registry_unavailable", (b"502 bad gateway", b"503 service unavailable", b"504 gateway timeout", b"500 internal server error")),
        ("network", (b"connection refused", b"connection reset", b"network is unreachable", b"no such host",
                     b"i/o timeout", b"tls handshake timeout", b"unexpected eof", b"connection timed out",
                     b"timeout awaiting response headers", b"temporary failure in name resolution")),
        ("deadline_exceeded", (b"context deadline exceeded",)),
        ("registry_error", (b"manifest unknown", b"failed to download vulnerability db", b"failed to download java db")),
    ):
        if any(marker in output for marker in markers):
            return category
    return "killed_or_signaled" if returncode is not None and (returncode < 0 or returncode == 137) else "unclassified_nonzero"


def command(args, timeout=30, required=True, *, action):
    need(action in ACTIONS, "COMMAND_ACTION_INVALID")
    def failure(code, category, stdout=b"", stderr=b"", returncode=None):
        raise Stop(code, {"action": action, "returncode": returncode,
                          "stdout_bytes": len(stdout or b""), "stderr_bytes": len(stderr or b""),
                          "timeout_seconds": timeout, "classification": category})
    try:
        result = subprocess.run(args, capture_output=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired as error:
        failure("COMMAND_TIMEOUT", "timeout", error.stdout, error.stderr)
    except OSError:
        failure("COMMAND_EXEC_FAILED", "execution_error")
    if len(result.stdout) > 1024 * 1024 or len(result.stderr) > 1024 * 1024:
        failure("COMMAND_OUTPUT_LIMIT", "output_limit", result.stdout, result.stderr, result.returncode)
    if required and result.returncode != 0:
        failure("COMMAND_FAILED", error_class(result.stdout, result.stderr, result.returncode), result.stdout, result.stderr, result.returncode)
    try:
        return result.stdout.decode("utf-8", errors="strict").strip()
    except UnicodeDecodeError:
        failure("COMMAND_OUTPUT_INVALID", "invalid_utf8", result.stdout, result.stderr, result.returncode)


def docker(*args, **kwargs):
    return command(["docker", *args], **kwargs)


def scalar(value, pattern, nullable=False):
    if nullable and value in (None, ""):
        return None
    need(type(value) is str and 0 < len(value) <= 500 and pattern.fullmatch(value), "SCAN_FIELD_INVALID")
    return value


def scan_projection(payload):
    """Keep typed package/advisory data, never ImageConfig, env, URLs or titles."""
    need(type(payload) is dict and payload.get("SchemaVersion") == 2, "SCAN_SCHEMA_INVALID")
    results = payload.get("Results")
    need(type(results) is list and bool(results), "SCAN_RESULTS_MISSING")
    packages = set()
    findings = []
    for result in results:
        need(type(result) is dict, "SCAN_RESULT_INVALID")
        for package in result.get("Packages") or []:
            need(type(package) is dict, "SCAN_PACKAGE_INVALID")
            packages.add((scalar(package.get("Name"), TOKEN), scalar(package.get("Version"), VERSION)))
        for item in result.get("Vulnerabilities") or []:
            need(type(item) is dict and item.get("Severity") in {"UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"}, "SCAN_FINDING_INVALID")
            findings.append({
                "id": scalar(item.get("VulnerabilityID"), ADVISORY),
                "package": scalar(item.get("PkgName"), TOKEN),
                "installed_version": scalar(item.get("InstalledVersion"), VERSION),
                "fixed_version": scalar(item.get("FixedVersion"), VERSION, nullable=True),
                "severity": item["Severity"],
            })
    return {
        "schema": "jaco-ci-image-scan/v1",
        "packages": [{"name": name, "version": version} for name, version in sorted(packages)],
        "findings": sorted(findings, key=lambda row: json.dumps(row, sort_keys=True)),
    }


def target_failures(component, projection):
    available = {row["name"] for row in projection["packages"]}
    need(set(TARGETS[component]) <= available, "TARGET_PACKAGE_INVENTORY_INCOMPLETE")
    return [row for row in projection["findings"] if row["id"] in TARGETS[component].get(row["package"], set())]


def runtime_env():
    # All values are public synthetic fixtures; never consume .env or host credentials.
    return {
        "APP_ENV": "production", "APP_NAME": "CourierCISynthetic", "APP_DEBUG": "false",
        "APP_KEY": "base64:" + base64.b64encode(bytes(range(32))).decode(),
        "APP_URL": "http://127.0.0.1:8000", "LOG_CHANNEL": "stderr",
        "CACHE_STORE": "array", "SESSION_DRIVER": "array", "QUEUE_CONNECTION": "sync",
        "DRIVER_STATIC_CACHE_STORE": "array", "DRIVER_STATISTICS_CACHE_STORE": "array",
        "DB_CONNECTION": "sqlite", "DB_DATABASE": ":memory:", "DB_URL": "",
        "MAIN_DB_DRIVER": "sqlite", "MAIN_DB_DATABASE": ":memory:", "MAIN_DB_URL": "",
        "SYSTEM_DB_DRIVER": "sqlite", "SYSTEM_DB_DATABASE": ":memory:", "SYSTEM_DB_URL": "",
        "REDIS_TLS": "false", "NIGHTWATCH_ENABLED": "false", "OIDC_ENABLED": "false",
        "SMARTCAPTCHA_ENABLED": "false", "MAIL_MAILER": "array", "BROADCAST_CONNECTION": "null",
    }


PHP_PROBE = r'''
$out = [];
foreach (["/api/v1/health", "/api/v1/health", "/api/v1/auth/me"] as $path) {
    $ctx = stream_context_create(["http" => ["ignore_errors" => true, "timeout" => 3, "header" => "Accept: application/json\r\n"]]);
    $body = @file_get_contents("http://127.0.0.1:8000".$path, false, $ctx);
    preg_match('/HTTP\/\S+ (\d{3})/', $http_response_header[0] ?? '', $match);
    $out[] = ["status" => (int) ($match[1] ?? 0), "health_ok" => $path !== "/api/v1/health" || ((json_decode($body ?: '', true)["status"] ?? '') === "ok")];
}
echo json_encode($out);
'''
NODE_PROBE = r'''
const http = require('http');
const request = () => new Promise((resolve, reject) => {
  const req = http.get('http://127.0.0.1:3225/auth', res => { res.resume(); resolve({status: res.statusCode}); });
  req.setTimeout(3000, () => { req.destroy(); reject(new Error('timeout')); }); req.on('error', reject);
});
(async () => console.log(JSON.stringify([await request(), await request()])))().catch(() => process.exit(1));
'''


def runtime(component, summary):
    uid = "10001" if component == "backend" else "1001"
    user = json.loads(docker("image", "inspect", "--format", "{{json .Config.User}}", IMAGE, action="image_user"))
    need(user == ("10001:10001" if component == "backend" else "nextjs"), "IMAGE_USER_MISMATCH")
    image_id = docker("image", "inspect", "--format", "{{.Id}}", IMAGE, action="image_id")
    need(re.fullmatch(r"sha256:[a-f0-9]{64}", image_id), "IMAGE_ID_INVALID")
    summary["image_id"] = image_id
    args = ["run", "--detach", "--pull", "never", "--name", CONTAINER, "--network", "none",
            "--read-only", "--user", uid + ":" + uid, "--cap-drop", "ALL",
            "--security-opt", "no-new-privileges:true", "--pids-limit", "256", "--memory", "2g",
            "--cpus", "2", "--log-driver", "none"]
    paths = ["/tmp"]
    if component == "backend":
        paths += ["/var/www/html/bootstrap/cache", "/var/www/html/storage/logs"]
        paths += ["/var/www/html/storage/framework/" + name for name in ("cache", "sessions", "testing", "views")]
        for key, value in runtime_env().items():
            args += ["--env", key + "=" + value]
    else:
        paths += ["/app/.next/cache"]
    for path in paths:
        args += ["--tmpfs", path + ":rw,noexec,nosuid,nodev,size=64m,uid=" + uid + ",gid=" + uid + ",mode=1770"]
    docker(*args, IMAGE, action="runtime_start")
    need(docker("exec", CONTAINER, "id", "-u", action="runtime_user") == uid, "RUNTIME_USER_MISMATCH")
    for _ in range(60):
        health = docker("inspect", "--format", "{{.State.Health.Status}}", CONTAINER, action="runtime_health")
        if health == "healthy":
            break
        need(health != "unhealthy", "IMAGE_HEALTHCHECK_FAILED")
        time.sleep(2)
    else:
        raise Stop("IMAGE_HEALTHCHECK_TIMEOUT")
    if component == "backend":
        version = docker("exec", CONTAINER, "php", "-r", "echo PHP_VERSION;", action="php_version")
        need(re.fullmatch(r"8\.4\.\d+", version), "PHP_VERSION_MISMATCH")
        rows = docker("exec", CONTAINER, "dpkg-query", "-W", "-f=${Package}\t${Version}\n", "perl-base", "libpcre2-8-0", action="debian_packages")
        inventory = dict(line.split("\t") for line in rows.splitlines())
        inventory["league/commonmark"] = docker("exec", CONTAINER, "php", "-r", 'require "vendor/autoload.php"; echo Composer\\InstalledVersions::getPrettyVersion("league/commonmark");', action="commonmark_version")
        probes = json.loads(docker("exec", CONTAINER, "php", "-r", PHP_PROBE, action="backend_smoke"))
        need([row["status"] for row in probes] == [200, 200, 401] and all(row["health_ok"] for row in probes), "API_WORKER_SMOKE_FAILED")
    else:
        version = docker("exec", CONTAINER, "node", "--version", action="node_version")
        need(version == "v24.22.1", "NODE_VERSION_MISMATCH")
        zlib = VERSIONS["frontend"]["zlib"]
        package = docker("exec", CONTAINER, "apk", "info", "--exists", "-v", "zlib=" + zlib, action="alpine_zlib")
        need(package == "zlib-" + zlib, "ZLIB_VERSION_MISMATCH")
        redirects = docker("exec", CONTAINER, "node", "-p", "require('follow-redirects/package.json').version", action="follow_redirects_version")
        inventory = {"zlib": zlib, "follow-redirects": redirects}
        probes = json.loads(docker("exec", CONTAINER, "node", "-e", NODE_PROBE, action="frontend_smoke"))
        need([row["status"] for row in probes] == [200, 200], "FRONTEND_AUTH_PAGE_SMOKE_FAILED")
    need(inventory == VERSIONS[component], "TARGET_RUNTIME_VERSION_MISMATCH")
    summary.update(runtime_version=version, package_versions=inventory, smoke_statuses=[row["status"] for row in probes], runtime="passed", network="none")


def scanner_args(cache):
    uid, gid = str(os.getuid()), str(os.getgid())
    return [
        "run", "--rm", "--name", SCANNER_CONTAINER, "--pull", "never", "--read-only",
        "--user", uid + ":" + gid, "--env", "HOME=/tmp", "--env", "DOCKER_CONFIG=/tmp/docker",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
        "--pids-limit", "256", "--memory", "2g", "--cpus", "2", "--log-driver", "none",
        "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=1g,uid=" + uid + ",gid=" + gid,
        "--mount", "type=bind,src=" + str(cache) + ",dst=/cache",
    ]


def download_database(private, summary):
    # Never attach the image, the report or a previous attempt's partial DB
    # to the network-enabled container. Cleanup owns the whole private tree.
    summary["db_attempts"] = []
    for attempt, (source, repository) in enumerate(DB_SOURCES, 1):
        cache = Path(tempfile.mkdtemp(dir=private, prefix="db-"))
        row = {"source": source, "attempt": attempt}
        summary["db_attempts"].append(row)
        try:
            docker(*scanner_args(cache), "--workdir", "/tmp", TRIVY, "image",
                   "--cache-dir", "/cache", "--no-progress", "--disable-telemetry", "--skip-version-check",
                   "--download-db-only", "--db-repository", repository, "--timeout", "4m",
                   timeout=270, action="scanner_db")
        except Stop as error:
            if not error.diagnostic:
                raise
            row["result"] = error.diagnostic["classification"]
            error.diagnostic.update(source=source, attempt=attempt)
            print(json.dumps({"action": "scanner_db", **row}), flush=True)
            if row["result"] not in DB_RETRYABLE or attempt == len(DB_SOURCES):
                raise
            shutil.rmtree(cache)
            time.sleep(5 * attempt)
            continue
        for name in ("trivy.db", "metadata.json"):
            path = cache / "db" / name
            need(path.is_file() and path.stat().st_size > 0, "SCANNER_DB_INCOMPLETE")
        row["result"] = "passed"
        print(json.dumps({"action": "scanner_db", **row}), flush=True)
        return cache
    raise Stop("SCANNER_DB_UNAVAILABLE")


def scan(component, summary, private, artifacts):
    docker("save", "--output", str(private / "image.tar"), IMAGE, timeout=180, action="image_save")
    os.chmod(private / "image.tar", 0o600)
    docker("pull", TRIVY, timeout=180, action="scanner_pull")
    cache = download_database(private, summary)
    output = Path(tempfile.mkdtemp(dir=private, prefix="output-"))
    docker(*scanner_args(cache), "--network", "none",
           "--mount", "type=bind,src=" + str(private / "image.tar") + ",dst=/scan/image.tar,readonly",
           "--mount", "type=bind,src=" + str(output) + ",dst=/out",
           "--workdir", "/scan", TRIVY, "image", "--input", "/scan/image.tar", "--cache-dir", "/cache",
           "--skip-db-update", "--offline-scan", "--skip-version-check", "--disable-telemetry", "--no-progress",
           "--scanners", "vuln", "--parallel", "1", "--list-all-pkgs", "--ignorefile", "/dev/null", "--exit-code", "0",
           "--format", "json", "--output", "/out/trivy-private.json", "--timeout", "10m", timeout=720, action="scanner_run")
    report = output / "trivy-private.json"
    need(report.stat().st_size <= 32 * 1024 * 1024, "SCAN_REPORT_SIZE_LIMIT")
    projection = scan_projection(json.loads(report.read_text()))
    (artifacts / "trivy.json").write_text(json.dumps(projection, sort_keys=True, indent=2) + "\n")
    failures = target_failures(component, projection)
    summary["target_findings_remaining"] = len(failures)
    summary["finding_counts"] = {severity: sum(row["severity"] == severity for row in projection["findings"]) for severity in ("CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN")}
    need(not failures, "TARGET_ADVISORY_STILL_REPORTED")
    summary["scan"] = "targeted_fixes_passed"


def cleanup(private):
    for name in (CONTAINER, SCANNER_CONTAINER):
        docker("rm", "--force", name, required=False, action="cleanup_runtime" if name == CONTAINER else "cleanup_scanner")
    docker("image", "rm", "--force", IMAGE, required=False, action="cleanup_image")
    if private.exists():
        shutil.rmtree(private)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("component", choices=("backend", "frontend"))
    parser.add_argument("phase", choices=("runtime", "scan", "cleanup"))
    args = parser.parse_args()
    summary = {"component": args.component, "scope": "synthetic_no_db_no_redis", "not_a_deployment": True, "all_cves_fixed": False}
    artifacts = None
    try:
        repo = "Jaco-Team/laravel-api-driver" if args.component == "backend" else "Jaco-Team/jaco_driver_site"
        branch = "main" if args.component == "backend" else "api-laravel"
        need(os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("GITHUB_EVENT_NAME") == "pull_request", "PR_CI_ONLY")
        need(os.environ.get("GITHUB_REPOSITORY") == repo and os.environ.get("GITHUB_BASE_REF") == branch, "CI_TARGET_MISMATCH")
        need(os.environ.get("RUNNER_OS") == "Linux" and os.environ.get("RUNNER_ARCH") == "X64", "CI_PLATFORM_MISMATCH")
        temporary = Path(os.environ["RUNNER_TEMP"])
        need(temporary.is_absolute() and temporary.is_dir(), "CI_TEMP_INVALID")
        private, artifacts = temporary / "security-image-private", temporary / "security-image-artifacts"
        for path in (private, artifacts):
            path.mkdir(mode=0o700, exist_ok=True)
        previous = artifacts / "summary.json"
        if previous.exists():
            summary = json.loads(previous.read_text())
        if args.phase == "runtime":
            runtime(args.component, summary)
        elif args.phase == "scan":
            need(summary.get("runtime") == "passed", "RUNTIME_CHECK_REQUIRED")
            scan(args.component, summary, private, artifacts)
        else:
            cleanup(private)
        summary[args.phase + "_completed"] = True
    except Exception as error:
        summary["status"] = "failed"
        summary["failed_phase"] = args.phase
        summary["error_code"] = str(error) if isinstance(error, Stop) else "IMAGE_CHECK_FAILED"
        if isinstance(error, Stop) and error.diagnostic is not None:
            summary.setdefault("command_failure", error.diagnostic)
        if artifacts:
            (artifacts / "summary.json").write_text(json.dumps(summary, sort_keys=True, indent=2) + "\n")
        print(json.dumps({"status": "failed", "code": summary["error_code"], "command_failure": summary.get("command_failure")}))
        raise SystemExit(1)
    summary["status"] = "failed" if summary.get("error_code") else (
        "passed" if summary.get("runtime") == "passed" and summary.get("scan") == "targeted_fixes_passed" else "incomplete"
    )
    (artifacts / "summary.json").write_text(json.dumps(summary, sort_keys=True, indent=2) + "\n")
    print(json.dumps({"status": "passed", "phase": args.phase}))


if __name__ == "__main__":
    main()
