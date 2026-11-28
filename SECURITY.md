# Security Policy / 安全策略

## Supported Versions / 支持版本

| Version | Supported |
| --- | --- |
| `1.4.x` (`main`) | Yes |
| `< 1.4.0` | No — please upgrade to the latest release |

## Reporting a Vulnerability / 漏洞报告

**Please do NOT report security vulnerabilities through public GitHub Issues.**

If you discover a security issue (such as authentication bypass, SSRF, secret leakage, path traversal, or privilege escalation):

1. Use GitHub's **Private Vulnerability Reporting** ("Security" → "Report a vulnerability") on [`lc020425-lang/tuhui-studio`](https://github.com/lc020425-lang/tuhui-studio/security), or contact the repository maintainer privately.
2. Include clear reproduction steps, affected files/endpoints, potential impact, and a sanitized proof of concept (never attach real API keys, tokens, or production database dumps).
3. We will acknowledge receipt promptly, coordinate a fix, and credit reporters in the release notes unless anonymity is requested.

## Security Boundaries & Hardening / 安全设计基线

- **Secrets at rest**: Provider API keys, outbound proxy passwords, and admin integration secrets are encrypted with `API_CONFIG_ENCRYPTION_KEY` and never returned in plaintext by API endpoints.
- **SSRF & remote fetch protection**: Remote URL downloads enforce protocol/IP allow-lists (`safeRemoteUrl.ts`) and strip `Authorization` headers across cross-origin redirects.
- **Health endpoint isolation**: Anonymous access to `/api/health` is restricted to container-internal loopback (`127.0.0.1` / `::1`); external requests require a valid session token.
- **Account isolation & approval**: Self-registered accounts start as `pending` with `0` quota until explicitly approved by an administrator; personal edition (`APP_EDITION=personal`) restricts sign-in strictly to `ADMIN_USERNAME`.
- **Automated security checks**: CI runs Gitleaks secret scanning and Semgrep CE static analysis (`docs/SECURITY_CHECKS.md`).
