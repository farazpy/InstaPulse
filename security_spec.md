# Security Specification — Phase 0: Payload-First Security TDD

## 1. Data Invariants

1. **Ownership & Identity Integrity**: Every document in `/accounts/{accountId}`, `/tasks/{taskId}`, `/logs/{logId}`, and `/scheduledPosts/{postId}` MUST carry an `ownerId` strictly matching `request.auth.uid`, and the caller MUST have a verified email (`request.auth.token.email_verified == true`).
2. **Relational Consistency (Global Consistency Invariant)**: A task in `/tasks/{taskId}` or a scheduled post in `/scheduledPosts/{postId}` cannot be created unless the referenced `/accounts/{incoming().accountId}` exists and its `ownerId` matches `request.auth.uid`.
3. **Strict Schema & Key Allowlisting**: Every `create` and `update` must pass `isValidAccount`, `isValidTask`, `isValidLog`, or `isValidScheduledPost`, enforcing exact key allowlists (`hasAll` and `hasOnly`), string length caps, numeric boundaries, and enum membership.
4. **Immutability & Temporal Integrity**: `ownerId` and `createdAt` are immutable across updates. `createdAt` on creation and `updatedAt` on creation/update must equal `request.time`. Activity logs (`/logs/{logId}`) are append-only (`update: if false`), and published posts (`status == 'published'`) are terminal-locked against client edits.
5. **Query Enforcer**: All `list` operations explicitly verify `resource.data.ownerId == request.auth.uid`.

## 2. The "Dirty Dozen" Payloads

1. **Payload 1 (Identity Spoofing on Account Create)**: `ownerId: "attacker_other_uid"` when authenticated as `"user_123"`.
2. **Payload 2 (Unverified Email Write)**: `request.auth.token.email_verified == false` attempting to create an `/accounts/{id}` document.
3. **Payload 3 (Shadow Field Injection on Account Update)**: Adding `"isAdmin": true` or `"bypassRateLimit": true` during an account status update.
4. **Payload 4 (Path Variable ID Poisoning)**: Creating `/accounts/{accountId}` with a 300-character or special-character document ID (`"bad$id/../../"`).
5. **Payload 5 (Denial of Wallet Oversized Session Blob)**: `encryptedSession` string exceeding `8192` bytes (e.g., 100KB payload).
6. **Payload 6 (Orphaned Task Creation)**: Creating `/tasks/{taskId}` referencing a non-existent `accountId` or an `accountId` owned by a different user.
7. **Payload 7 (Immutable Field Tampering)**: Updating `createdAt` or `ownerId` on an existing `/accounts/{accountId}` document.
8. **Payload 8 (Forged Client Timestamp)**: Submitting a past or future `createdAt` or `updatedAt` that does not equal `request.time`.
9. **Payload 9 (Invalid Enum State Transition)**: Setting account `status` to `"hacked_root"` or task `progress` to `999`.
10. **Payload 10 (Cross-Tenant List Scraping)**: Querying `/accounts` without filtering `ownerId == request.auth.uid`.
11. **Payload 11 (Audit Log Tampering)**: Attempting an `update` on `/logs/{logId}` to rewrite historical audit messages.
12. **Payload 12 (Value Poisoning on Update)**: Updating `followers` on `/accounts/{accountId}` with a string `"one_million"` instead of an integer >= 0.
