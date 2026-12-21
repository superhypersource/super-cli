import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type {
  ApprovalErrorCode,
  ApprovalPlanBinding,
  ApprovalTokenIssue,
  ApprovalTokenStoreLike,
} from "../types.ts";

export const MAX_APPROVAL_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const APPROVAL_TOKEN_PREFIX = "sup_apr_";

const REPO_SLUG_PATTERN = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i;

interface StoredApprovalRecord {
  token: string;
  planHash: string;
  binding: ApprovalPlanBinding;
  createdAt: number;
  expiresAt: number;
  used: boolean;
}

/**
 * Normalizes and validates an allowlist of GitHub repositories in `owner/repo` format.
 */
export function normalizeAllowlist(raw: unknown): string[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : null;

  if (!items) {
    throw new Error("Invalid allowlist: expected an array of 'owner/repo' strings.");
  }

  const normalized = new Set<string>();
  for (const item of items) {
    if (typeof item !== "string") {
      throw new Error("Invalid allowlist entry: expected string in 'owner/repo' format.");
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!REPO_SLUG_PATTERN.test(trimmed)) {
      throw new Error(
        `Invalid allowlist repository "${trimmed}": expected strict 'owner/repo' format.`,
      );
    }
    normalized.add(trimmed.toLowerCase());
  }

  return [...normalized].sort();
}

export function normalizeBinding(binding: ApprovalPlanBinding): ApprovalPlanBinding {
  return {
    action: binding.action.trim(),
    targetRepos: normalizeAllowlist(binding.targetRepos),
    outDir: binding.outDir ? binding.outDir : null,
    orgRoot: binding.orgRoot,
    sector: binding.sector.trim().toLowerCase(),
    brand: binding.brand.trim(),
  };
}

export function computePlanHash(binding: ApprovalPlanBinding): string {
  const canonical = normalizeBinding(binding);
  return createHash("sha256")
    .update(JSON.stringify(canonical), "utf8")
    .digest("hex");
}

function tokenFingerprint(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * In-memory single-use approval token store with strict 10-minute max TTL
 * and cryptographic plan-hash binding to exact target repos and canonical outDir.
 */
export class ApprovalTokenStore implements ApprovalTokenStoreLike {
  private readonly records = new Map<string, StoredApprovalRecord>();
  private readonly defaultClock: () => number;

  constructor(clock: () => number = () => Date.now()) {
    this.defaultClock = clock;
  }

  private pruneExpired(nowMs: number): void {
    for (const [key, record] of this.records.entries()) {
      if (nowMs > record.expiresAt && record.used) {
        this.records.delete(key);
      }
    }
  }

  issue(
    binding: ApprovalPlanBinding,
    options?: { ttlMs?: number; now?: () => number },
  ): ApprovalTokenIssue {
    const nowFn = options?.now ?? this.defaultClock;
    const nowMs = nowFn();
    this.pruneExpired(nowMs);

    const requestedTtl = options?.ttlMs ?? MAX_APPROVAL_TTL_MS;
    if (!Number.isFinite(requestedTtl) || requestedTtl <= 0) {
      throw new Error("Approval token TTL must be a positive finite duration.");
    }
    const ttlMs = Math.min(requestedTtl, MAX_APPROVAL_TTL_MS);

    const normalized = normalizeBinding(binding);
    const planHash = computePlanHash(normalized);
    const token = `${APPROVAL_TOKEN_PREFIX}${randomBytes(24).toString("hex")}`;
    const expiresAt = nowMs + ttlMs;

    this.records.set(tokenFingerprint(token), {
      token,
      planHash,
      binding: normalized,
      createdAt: nowMs,
      expiresAt,
      used: false,
    });

    return {
      token,
      planHash,
      expiresAt: new Date(expiresAt).toISOString(),
      ttlMs,
      binding: normalized,
    };
  }

  peek(
    token: string | undefined,
    options?: { now?: () => number },
  ):
    | { ok: true; planHash: string; binding: ApprovalPlanBinding }
    | { ok: false; code: ApprovalErrorCode; error: string } {
    if (typeof token !== "string" || token.trim().length === 0) {
      return {
        ok: false,
        code: "APPROVAL_REQUIRED",
        error:
          "Approval token required for execute mode. Run dry-run first (execute: false) to generate a single-use approvalToken.",
      };
    }

    const trimmed = token.trim();
    const record = this.records.get(tokenFingerprint(trimmed));
    if (!record || !constantTimeEquals(trimmed, record.token)) {
      return {
        ok: false,
        code: "APPROVAL_INVALID",
        error: "Invalid approval token. Run dry-run to generate a new single-use approvalToken.",
      };
    }

    if (record.used) {
      return {
        ok: false,
        code: "APPROVAL_ALREADY_USED",
        error: "Approval token has already been used (tokens are single-use).",
      };
    }

    const nowFn = options?.now ?? this.defaultClock;
    if (nowFn() > record.expiresAt) {
      return {
        ok: false,
        code: "APPROVAL_EXPIRED",
        error: "Approval token has expired (maximum lifetime is 10 minutes).",
      };
    }

    return {
      ok: true,
      planHash: record.planHash,
      binding: record.binding,
    };
  }

  consume(
    token: string | undefined,
    expectedBinding: ApprovalPlanBinding,
    options?: { now?: () => number },
  ):
    | { ok: true; planHash: string; binding: ApprovalPlanBinding }
    | { ok: false; code: ApprovalErrorCode; error: string } {
    const check = this.peek(token, options);
    if (!check.ok) {
      return check;
    }

    const trimmed = (token as string).trim();
    const record = this.records.get(tokenFingerprint(trimmed))!;
    const expectedHash = computePlanHash(expectedBinding);

    if (!constantTimeEquals(record.planHash, expectedHash)) {
      return {
        ok: false,
        code: "APPROVAL_MISMATCH",
        error:
          "Approval token does not match the requested target repositories, canonical outDir, or execution parameters.",
      };
    }

    record.used = true;
    return {
      ok: true,
      planHash: record.planHash,
      binding: record.binding,
    };
  }
}

export const defaultApprovalStore = new ApprovalTokenStore();
