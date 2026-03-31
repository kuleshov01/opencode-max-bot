# AGENTS.md

Instructions for AI agents working on this project.

## Build, Lint, and Test Commands

```bash
# Development
npm run build && npm start  # Build and start
npm start                  # Start bot

# Quality checks (required before PR)
npm run lint && npm run build && npm test

# Linting and formatting
npm run lint    # ESLint (zero warnings)
npm run format  # Prettier auto-format

# Testing
npm test                              # All tests
npx vitest run tests/file.test.ts     # Single file
npx vitest run --test-name-pattern "pattern"  # Pattern match
npm run test:coverage                 # With coverage
```

**ESLint rules:** No `console` (except logger), warnings for `any` and unused vars (`_` prefix to ignore).

## Code Style

### TypeScript

- Strict mode; explicit types preferred
- `const` over `let`; `async/await` over `.then()`
- Keep functions small and focused

### Imports (NodeNext)

**Always include `.js` extension** (required for ESM):
```typescript
// ✅
import { Bot } from "grammy";
import { config } from "../config.js";

// ❌
import { config } from "../config";
```

### Naming

- Files: kebab-case
- Classes/Types: PascalCase
- Functions/Variables: camelCase
- Constants: UPPER_SNAKE_CASE
- Private members: `_` prefix

### Error Handling

```typescript
try {
  await client.session.prompt({ path: { id }, body: { parts } });
} catch (error) {
  logger.error("[Session] Failed", { sessionId: id, error });
  await ctx.reply(ctx.t("error.session.prompt_failed"));
}
```
**Rules:** Log with context, never expose stack traces to users.

### Logging

Use `src/utils/logger.js` only:
```typescript
import { logger } from "../utils/logger.js";

logger.debug("[C] Details");   // callbacks, keyboard, SSE
logger.info("[C] Events");     // lifecycle, status
logger.warn("[C] Issues");     // timeouts, retries
logger.error("[C] Critical", error);
```
**Never use `console.log`** in feature code.

## Testing

- `tests/` mirrors `src/` structure
- Naming: `*.test.ts`
- Pattern: Arrange-Act-Assert
- Mocking: `vi.hoisted()` + `vi.mock()`

```typescript
import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ fn: vi.fn() }));

vi.mock("../../src/dep.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/dep.js")>(
    "../../src/dep.js"
  );
  return { ...actual, fn: mocked.fn };
});

describe("module", () => {
  beforeEach(() => mocked.fn.mockReset());
  
  it("should work", () => {
    expect(fn()).toEqual(expected);
  });
});
```

## Git

### Commits (Conventional Commits)

```
<type>(<scope>): <description>

Types: feat, fix, docs, style, refactor, test, chore, ci, build, perf
Examples: feat(keyboard): add icon, fix(session): timeout
```

### Branches

```
<type>/<short-description>

feat/model-selector, fix/session-timeout
```

### Pull Requests

- One change per PR
- Title follows Conventional Commits
- Must pass: `npm run lint && npm run build && npm test`
- Branch rebased on `main`

## Key Rules

- **Reply in user's language**
- **Confirm major decisions** before executing
- **Never commit automatically**
- **Use absolute paths** with file tools
- **Bot commands** in `src/bot/commands/definitions.ts` only

## OpenCode SDK Reference

```typescript
import { createOpencodeClient } from "@opencode-ai/sdk";
const client = createOpencodeClient({ baseUrl: "http://localhost:4096" });

await client.session.create({ body: { title: "Session" } });
await client.session.prompt({
  path: { id: "session-id" },
  body: { parts: [{ type: "text", text: "Task" }] },
});

const events = await client.event.subscribe();
for await (const event of events.stream) { /* handle */ }
```

## Workflow

1. Read `PRODUCT.md` and `CONCEPT.md` first
2. Inspect existing code before implementing
3. Get confirmation for architecture changes
4. Write/update tests for new functionality
5. Run: `npm run lint && npm run build && npm test`
6. Update `PRODUCT.md` checkboxes when done
