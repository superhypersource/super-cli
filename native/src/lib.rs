//! super_cli_native — Clean-room MIT-licensed Phase 2 Rust native primitives for super-cli.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

const SKIPPED_DIRS: [&str; 5] = [".git", "node_modules", "dist", "target", "coverage"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretSeverity {
    Critical,
    High,
    Warn,
}

impl SecretSeverity {
    pub fn as_str(&self) -> &'static str {
        match self {
            SecretSeverity::Critical => "CRITICAL",
            SecretSeverity::High => "HIGH",
            SecretSeverity::Warn => "WARN",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SecretFinding {
    pub file: String,
    pub line: usize,
    pub rule: &'static str,
    pub rule_id: &'static str,
    pub title: &'static str,
    pub severity: SecretSeverity,
    pub entropy: f64,
    pub preview: String,
    pub remediation: &'static str,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SecretScanReport {
    pub target_dir: String,
    pub backend: &'static str,
    pub files_scanned: usize,
    pub scanned_lines: usize,
    pub critical_count: usize,
    pub high_count: usize,
    pub warn_count: usize,
    pub findings: Vec<SecretFinding>,
    pub passed: bool,
}

struct RuleSpec {
    rule: &'static str,
    rule_id: &'static str,
    title: &'static str,
    severity: SecretSeverity,
    remediation: &'static str,
}

const RULE_GITHUB: RuleSpec = RuleSpec {
    rule: "github-token",
    rule_id: "HYP-SEC-001",
    title: "GitHub Personal Access Token",
    severity: SecretSeverity::Critical,
    remediation: "Revoke token in GitHub Settings and load via process.env.GITHUB_TOKEN.",
};

const RULE_AWS: RuleSpec = RuleSpec {
    rule: "aws-access-key",
    rule_id: "HYP-SEC-002",
    title: "AWS Access Key Identifier",
    severity: SecretSeverity::Critical,
    remediation: "Rotate IAM credentials immediately and use short-lived OIDC/STS roles.",
};

const RULE_STRIPE: RuleSpec = RuleSpec {
    rule: "stripe-live-key",
    rule_id: "HYP-SEC-003",
    title: "Live API Secret Key",
    severity: SecretSeverity::Critical,
    remediation: "Remove hardcoded live key from source and store in an encrypted secret manager.",
};

const RULE_GOOGLE: RuleSpec = RuleSpec {
    rule: "google-api-key",
    rule_id: "HYP-SEC-004",
    title: "Google / Gemini API Key Pattern",
    severity: SecretSeverity::High,
    remediation: "Move API key to runtime environment variable and restrict key scope.",
};

const RULE_PEM: RuleSpec = RuleSpec {
    rule: "private-key-header",
    rule_id: "HYP-SEC-005",
    title: "PEM Private Key Material",
    severity: SecretSeverity::Critical,
    remediation: "Never commit private key material; use ssh-agent or external KMS.",
};

const RULE_ENTROPY: RuleSpec = RuleSpec {
    rule: "high-entropy-credential",
    rule_id: "HYP-SEC-006",
    title: "High-Entropy Credential Assignment",
    severity: SecretSeverity::Warn,
    remediation: "Replace literal credential with an environment variable placeholder.",
};

pub fn shannon_entropy(input: &str) -> f64 {
    if input.is_empty() {
        return 0.0;
    }
    let mut freq: HashMap<char, usize> = HashMap::new();
    let mut total = 0usize;
    for ch in input.chars() {
        *freq.entry(ch).or_insert(0) += 1;
        total += 1;
    }
    let len = total as f64;
    let raw = freq.values().fold(0.0, |acc, &count| {
        let p = (count as f64) / len;
        acc - p * p.log2()
    });
    let rounded = (raw * 100.0).round() / 100.0;
    if rounded == 0.0 {
        0.0
    } else {
        rounded
    }
}

fn redact_secret(raw: &str) -> String {
    let chars: Vec<char> = raw.chars().collect();
    if chars.len() <= 8 {
        return "****".to_string();
    }
    let head: String = chars.iter().take(4).collect();
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{head}****{tail}")
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn has_left_boundary(bytes: &[u8], pos: usize) -> bool {
    pos == 0 || !is_word_byte(bytes[pos - 1])
}

fn has_right_boundary(bytes: &[u8], end: usize) -> bool {
    end >= bytes.len() || !is_word_byte(bytes[end])
}

fn is_ignored_candidate(candidate: &str) -> bool {
    candidate.contains("****")
        || candidate.contains("EXAMPLE")
        || candidate.contains("PLACEHOLDER")
}

fn push_hit(
    out: &mut Vec<SecretFinding>,
    spec: &RuleSpec,
    file: &str,
    line_no: usize,
    candidate: &str,
    entropy: f64,
) {
    out.push(SecretFinding {
        file: file.to_string(),
        line: line_no,
        rule: spec.rule,
        rule_id: spec.rule_id,
        title: spec.title,
        severity: spec.severity,
        entropy,
        preview: redact_secret(candidate),
        remediation: spec.remediation,
    });
}

fn scan_github(line: &str, file: &str, line_no: usize, out: &mut Vec<SecretFinding>) {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i + 4 < bytes.len() {
        if bytes[i] == b'g'
            && bytes[i + 1] == b'h'
            && matches!(bytes[i + 2], b'p' | b'o' | b'u' | b's' | b'r')
            && bytes[i + 3] == b'_'
            && has_left_boundary(bytes, i)
        {
            let mut end = i + 4;
            while end < bytes.len() && is_word_byte(bytes[end]) {
                end += 1;
            }
            if end - (i + 4) >= 16 && has_right_boundary(bytes, end) {
                let candidate = &line[i..end];
                if !is_ignored_candidate(candidate) {
                    push_hit(
                        out,
                        &RULE_GITHUB,
                        file,
                        line_no,
                        candidate,
                        shannon_entropy(candidate),
                    );
                }
                i = end;
                continue;
            }
        }
        i += 1;
    }
}

fn scan_aws(line: &str, file: &str, line_no: usize, out: &mut Vec<SecretFinding>) {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i + 20 <= bytes.len() {
        if &bytes[i..i + 4] == b"AKIA" && has_left_boundary(bytes, i) {
            let end = i + 20;
            let valid = bytes[i + 4..end]
                .iter()
                .all(|&b| b.is_ascii_digit() || b.is_ascii_uppercase());
            if valid && has_right_boundary(bytes, end) {
                let candidate = &line[i..end];
                if !is_ignored_candidate(candidate) {
                    push_hit(
                        out,
                        &RULE_AWS,
                        file,
                        line_no,
                        candidate,
                        shannon_entropy(candidate),
                    );
                }
                i = end;
                continue;
            }
        }
        i += 1;
    }
}

fn scan_stripe(line: &str, file: &str, line_no: usize, out: &mut Vec<SecretFinding>) {
    let bytes = line.as_bytes();
    let prefix = b"sk_live_";
    let mut i = 0;
    while i + prefix.len() < bytes.len() {
        if bytes[i..].starts_with(prefix) && has_left_boundary(bytes, i) {
            let mut end = i + prefix.len();
            while end < bytes.len() && bytes[end].is_ascii_alphanumeric() {
                end += 1;
            }
            if end - (i + prefix.len()) >= 16 && has_right_boundary(bytes, end) {
                let candidate = &line[i..end];
                if !is_ignored_candidate(candidate) {
                    push_hit(
                        out,
                        &RULE_STRIPE,
                        file,
                        line_no,
                        candidate,
                        shannon_entropy(candidate),
                    );
                }
                i = end;
                continue;
            }
        }
        i += 1;
    }
}

fn scan_google(line: &str, file: &str, line_no: usize, out: &mut Vec<SecretFinding>) {
    let bytes = line.as_bytes();
    let prefix = b"AIza";
    let mut i = 0;
    while i + prefix.len() < bytes.len() {
        if bytes[i..].starts_with(prefix) && has_left_boundary(bytes, i) {
            let mut end = i + prefix.len();
            while end < bytes.len()
                && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'-' || bytes[end] == b'_')
            {
                end += 1;
            }
            while end > i + prefix.len() && !is_word_byte(bytes[end - 1]) {
                end -= 1;
            }
            if end - (i + prefix.len()) >= 20 && has_right_boundary(bytes, end) {
                let candidate = &line[i..end];
                if !is_ignored_candidate(candidate) {
                    push_hit(
                        out,
                        &RULE_GOOGLE,
                        file,
                        line_no,
                        candidate,
                        shannon_entropy(candidate),
                    );
                }
                i = end;
                continue;
            }
        }
        i += 1;
    }
}

fn scan_pem(line: &str, file: &str, line_no: usize, out: &mut Vec<SecretFinding>) {
    const HEADERS: [&str; 4] = [
        concat!("-----BEGIN ", "PRIVATE KEY-----"),
        concat!("-----BEGIN ", "RSA PRIVATE KEY-----"),
        concat!("-----BEGIN ", "EC PRIVATE KEY-----"),
        concat!("-----BEGIN ", "OPENSSH PRIVATE KEY-----"),
    ];

    let mut pos = 0;
    while pos < line.len() {
        let mut best: Option<(usize, &str)> = None;
        for &header in &HEADERS {
            if let Some(rel) = line[pos..].find(header) {
                let abs = pos + rel;
                if best.is_none_or(|(b, _)| abs < b) {
                    best = Some((abs, header));
                }
            }
        }
        let Some((start, header)) = best else {
            break;
        };
        if !is_ignored_candidate(header) {
            push_hit(
                out,
                &RULE_PEM,
                file,
                line_no,
                header,
                shannon_entropy(header),
            );
        }
        pos = start + header.len();
    }
}

fn scan_entropy_assignments(line: &str, file: &str, line_no: usize, out: &mut Vec<SecretFinding>) {
    const KEYWORDS: [&[u8]; 5] = [b"AUTH_TOKEN", b"API_KEY", b"SECRET", b"TOKEN", b"PASSWORD"];
    let bytes = line.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        let matched = KEYWORDS.iter().find(|&&kw| {
            i + kw.len() <= bytes.len()
                && bytes[i..i + kw.len()]
                    .iter()
                    .zip(kw.iter())
                    .all(|(a, b)| a.to_ascii_uppercase() == *b)
        });

        let Some(&kw) = matched else {
            i += 1;
            continue;
        };

        let mut j = i + kw.len();
        while j < bytes.len() && bytes[j].is_ascii_whitespace() {
            j += 1;
        }
        if j >= bytes.len() || (bytes[j] != b':' && bytes[j] != b'=') {
            i += 1;
            continue;
        }
        j += 1;
        while j < bytes.len() && bytes[j].is_ascii_whitespace() {
            j += 1;
        }
        if j >= bytes.len() || (bytes[j] != b'"' && bytes[j] != b'\'') {
            i += 1;
            continue;
        }
        let val_start = j + 1;
        let mut val_end = val_start;
        while val_end < bytes.len()
            && (bytes[val_end].is_ascii_alphanumeric()
                || matches!(bytes[val_end], b'+' | b'/' | b'_' | b'=' | b'-'))
        {
            val_end += 1;
        }
        if val_end - val_start >= 20
            && val_end < bytes.len()
            && (bytes[val_end] == b'"' || bytes[val_end] == b'\'')
        {
            let candidate = &line[val_start..val_end];
            let entropy = shannon_entropy(candidate);
            if entropy >= 3.4 && !is_ignored_candidate(candidate) {
                push_hit(out, &RULE_ENTROPY, file, line_no, candidate, entropy);
            }
            i = val_end + 1;
            continue;
        }

        i += 1;
    }
}

pub fn scan_line_for_secrets(line: &str, file: &str, line_no: usize) -> Vec<SecretFinding> {
    let mut hits = Vec::new();
    scan_github(line, file, line_no, &mut hits);
    scan_aws(line, file, line_no, &mut hits);
    scan_stripe(line, file, line_no, &mut hits);
    scan_google(line, file, line_no, &mut hits);
    scan_pem(line, file, line_no, &mut hits);
    scan_entropy_assignments(line, file, line_no, &mut hits);
    hits
}

pub fn scan_text_for_secrets(text: &str, file: &str) -> Vec<SecretFinding> {
    let mut findings = Vec::new();
    for (idx, raw_line) in text.split('\n').enumerate() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        findings.extend(scan_line_for_secrets(line, file, idx + 1));
    }
    findings
}

fn is_dotenv_file(rel_path: &str) -> bool {
    let file_name = rel_path.rsplit('/').next().unwrap_or(rel_path);
    let is_env = file_name == ".env" || file_name.starts_with(".env.");
    is_env && !rel_path.ends_with(".env.example")
}

fn collect_files(current: &Path, out: &mut Vec<PathBuf>) -> Result<(), String> {
    let entries = fs::read_dir(current)
        .map_err(|e| format!("failed to read directory {}: {e}", current.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("failed to read directory entry: {e}"))?;
        let file_name = entry.file_name();
        let name_str = file_name.to_string_lossy();
        if SKIPPED_DIRS.contains(&name_str.as_ref()) {
            continue;
        }
        let file_type = entry
            .file_type()
            .map_err(|e| format!("failed to inspect entry {}: {e}", entry.path().display()))?;
        let full_path = entry.path();
        if file_type.is_dir() {
            collect_files(&full_path, out)?;
        } else if file_type.is_file() {
            out.push(full_path);
        }
    }
    Ok(())
}

pub fn scan_directory(target_dir: &str) -> Result<SecretScanReport, String> {
    let root = Path::new(target_dir);
    let mut files = Vec::new();
    collect_files(root, &mut files)?;

    let mut rel_entries: Vec<(String, PathBuf)> = files
        .into_iter()
        .map(|full_path| {
            let rel = full_path
                .strip_prefix(root)
                .unwrap_or(&full_path)
                .to_string_lossy()
                .replace('\\', "/");
            (rel, full_path)
        })
        .collect();
    rel_entries.sort_by(|a, b| a.0.cmp(&b.0));

    let files_scanned = rel_entries.len();
    let mut scanned_lines = 0usize;
    let mut findings = Vec::new();

    for (rel_path, full_path) in rel_entries {
        if is_dotenv_file(&rel_path) {
            findings.push(SecretFinding {
                file: rel_path,
                line: 1,
                rule: "dotenv-file",
                rule_id: "SUP-SEC-ENV",
                title: "Dotenv Configuration File",
                severity: SecretSeverity::High,
                entropy: 0.0,
                preview: ".env file present".to_string(),
                remediation: "Remove .env files from version control and commit only .env.example.",
            });
            continue;
        }

        let Ok(content) = fs::read_to_string(&full_path) else {
            continue;
        };
        if content.contains('\0') {
            continue;
        }

        for (idx, raw_line) in content.split('\n').enumerate() {
            let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
            scanned_lines += 1;
            findings.extend(scan_line_for_secrets(line, &rel_path, idx + 1));
        }
    }

    let critical_count = findings
        .iter()
        .filter(|f| f.severity == SecretSeverity::Critical)
        .count();
    let high_count = findings
        .iter()
        .filter(|f| f.severity == SecretSeverity::High)
        .count();
    let warn_count = findings
        .iter()
        .filter(|f| f.severity == SecretSeverity::Warn)
        .count();

    Ok(SecretScanReport {
        target_dir: target_dir.to_string(),
        backend: "phase2-rust",
        files_scanned,
        scanned_lines,
        critical_count,
        high_count,
        warn_count,
        findings,
        passed: critical_count == 0 && high_count == 0,
    })
}

#[cfg(not(test))]
mod napi_bridge {
    use napi::Result as NapiResult;
    use napi_derive::napi;

    use crate::{scan_directory as rust_scan_directory, scan_text_for_secrets as rust_scan_text};

    #[napi(object)]
    pub struct JsSecretFinding {
        pub file: String,
        pub line: u32,
        pub rule: String,
        pub rule_id: String,
        pub title: String,
        pub severity: String,
        pub entropy: f64,
        pub preview: String,
        pub remediation: String,
    }

    #[napi(object)]
    pub struct JsSecretScanReport {
        pub target_dir: String,
        pub backend: String,
        pub files_scanned: u32,
        pub scanned_lines: u32,
        pub critical_count: u32,
        pub high_count: u32,
        pub warn_count: u32,
        pub findings: Vec<JsSecretFinding>,
        pub passed: bool,
    }

    #[napi]
    pub fn backend_id() -> String {
        "phase2-rust".to_string()
    }

    #[napi]
    pub fn scan_directory(target_dir: String) -> NapiResult<JsSecretScanReport> {
        let report = rust_scan_directory(&target_dir)
            .map_err(|e| napi::Error::from_reason(e))?;
        Ok(JsSecretScanReport {
            target_dir: report.target_dir,
            backend: report.backend.to_string(),
            files_scanned: report.files_scanned as u32,
            scanned_lines: report.scanned_lines as u32,
            critical_count: report.critical_count as u32,
            high_count: report.high_count as u32,
            warn_count: report.warn_count as u32,
            findings: report
                .findings
                .into_iter()
                .map(|f| JsSecretFinding {
                    file: f.file,
                    line: f.line as u32,
                    rule: f.rule.to_string(),
                    rule_id: f.rule_id.to_string(),
                    title: f.title.to_string(),
                    severity: f.severity.as_str().to_string(),
                    entropy: f.entropy,
                    preview: f.preview,
                    remediation: f.remediation.to_string(),
                })
                .collect(),
            passed: report.passed,
        })
    }

    #[napi]
    pub fn scan_text_for_secrets(text: String, file: String) -> Vec<JsSecretFinding> {
        rust_scan_text(&text, &file)
            .into_iter()
            .map(|f| JsSecretFinding {
                file: f.file,
                line: f.line as u32,
                rule: f.rule.to_string(),
                rule_id: f.rule_id.to_string(),
                title: f.title.to_string(),
                severity: f.severity.as_str().to_string(),
                entropy: f.entropy,
                preview: f.preview,
                remediation: f.remediation.to_string(),
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[derive(Debug)]
    struct SharedVector {
        id: String,
        input: String,
        expected: Vec<(String, String)>,
    }

    fn parse_json_string(bytes: &[u8], idx: &mut usize) -> String {
        assert_eq!(bytes[*idx], b'"');
        *idx += 1;
        let mut out = String::new();
        while *idx < bytes.len() {
            let b = bytes[*idx];
            *idx += 1;
            if b == b'"' {
                break;
            }
            if b == b'\\' {
                let esc = bytes[*idx];
                *idx += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    other => out.push(other as char),
                }
            } else {
                out.push(b as char);
            }
        }
        out
    }

    fn skip_ws(bytes: &[u8], idx: &mut usize) {
        while *idx < bytes.len() && bytes[*idx].is_ascii_whitespace() {
            *idx += 1;
        }
    }

    fn load_shared_vectors() -> Vec<SharedVector> {
        let raw = include_str!("../../tests/fixtures/secret-scanner-vectors.json");
        let bytes = raw.as_bytes();
        let mut idx = 0;
        let mut vectors = Vec::new();

        skip_ws(bytes, &mut idx);
        assert_eq!(bytes[idx], b'[');
        idx += 1;

        loop {
            skip_ws(bytes, &mut idx);
            if bytes[idx] == b']' {
                break;
            }
            if bytes[idx] == b',' {
                idx += 1;
                continue;
            }
            assert_eq!(bytes[idx], b'{');
            idx += 1;

            let mut id = String::new();
            let mut input = String::new();
            let mut expected = Vec::new();

            loop {
                skip_ws(bytes, &mut idx);
                if bytes[idx] == b'}' {
                    idx += 1;
                    break;
                }
                if bytes[idx] == b',' {
                    idx += 1;
                    continue;
                }
                let key = parse_json_string(bytes, &mut idx);
                skip_ws(bytes, &mut idx);
                assert_eq!(bytes[idx], b':');
                idx += 1;
                skip_ws(bytes, &mut idx);

                match key.as_str() {
                    "id" => id = parse_json_string(bytes, &mut idx),
                    "parts" => {
                        assert_eq!(bytes[idx], b'[');
                        idx += 1;
                        loop {
                            skip_ws(bytes, &mut idx);
                            if bytes[idx] == b']' {
                                idx += 1;
                                break;
                            }
                            if bytes[idx] == b',' {
                                idx += 1;
                                continue;
                            }
                            input.push_str(&parse_json_string(bytes, &mut idx));
                        }
                    }
                    "expected" => {
                        assert_eq!(bytes[idx], b'[');
                        idx += 1;
                        loop {
                            skip_ws(bytes, &mut idx);
                            if bytes[idx] == b']' {
                                idx += 1;
                                break;
                            }
                            if bytes[idx] == b',' {
                                idx += 1;
                                continue;
                            }
                            assert_eq!(bytes[idx], b'{');
                            idx += 1;
                            let mut rule_id = String::new();
                            let mut severity = String::new();
                            loop {
                                skip_ws(bytes, &mut idx);
                                if bytes[idx] == b'}' {
                                    idx += 1;
                                    break;
                                }
                                if bytes[idx] == b',' {
                                    idx += 1;
                                    continue;
                                }
                                let ek = parse_json_string(bytes, &mut idx);
                                skip_ws(bytes, &mut idx);
                                assert_eq!(bytes[idx], b':');
                                idx += 1;
                                skip_ws(bytes, &mut idx);
                                let ev = parse_json_string(bytes, &mut idx);
                                if ek == "ruleId" {
                                    rule_id = ev;
                                } else if ek == "severity" {
                                    severity = ev;
                                }
                            }
                            expected.push((rule_id, severity));
                        }
                    }
                    other => panic!("unexpected key: {other}"),
                }
            }

            vectors.push(SharedVector {
                id,
                input,
                expected,
            });
        }

        vectors
    }

    #[test]
    fn matches_all_shared_secret_vectors() {
        let vectors = load_shared_vectors();
        assert!(vectors.len() >= 15);
        for vector in vectors {
            let hits = scan_text_for_secrets(&vector.input, "vector.txt");
            let actual: Vec<(String, String)> = hits
                .iter()
                .map(|h| (h.rule_id.to_string(), h.severity.as_str().to_string()))
                .collect();
            assert_eq!(actual, vector.expected, "vector '{}' mismatch", vector.id);
            for hit in &hits {
                assert!(
                    hit.preview.contains("****"),
                    "finding in '{}' must be redacted",
                    vector.id
                );
            }
        }
    }

    #[test]
    fn detects_dotenv_and_skips_example_and_binary() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp_dir = std::env::temp_dir().join(format!("super-cli-native-test-{nanos}"));
        fs::create_dir_all(&temp_dir).unwrap();

        fs::write(temp_dir.join(".env"), "SECRET=123\n").unwrap();
        fs::write(temp_dir.join(".env.example"), "SECRET=placeholder\n").unwrap();
        fs::write(temp_dir.join("binary.bin"), [0u8, 1, 2, 3]).unwrap();
        let stripe = ["sk_live_", "9988776655AaBbCcDdEeFfGg"].concat();
        fs::write(temp_dir.join("app.ts"), format!("const k = \"{stripe}\";\n")).unwrap();

        let report = scan_directory(temp_dir.to_str().unwrap()).unwrap();
        fs::remove_dir_all(&temp_dir).unwrap();

        assert_eq!(report.backend, "phase2-rust");
        assert_eq!(report.files_scanned, 4);
        assert!(!report.passed);
        assert!(report.findings.iter().any(|f| f.rule == "dotenv-file"));
        assert!(report.findings.iter().any(|f| f.rule_id == "HYP-SEC-003"));
        assert!(!report
            .findings
            .iter()
            .any(|f| f.file.ends_with(".env.example")));
    }
}
