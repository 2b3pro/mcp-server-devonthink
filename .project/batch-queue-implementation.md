# Batch Task Queue Implementation Plan

**Status:** Ready for implementation
**Created:** 2026-01-01
**Purpose:** Add pseudo-async batch execution for complex multi-step DEVONthink operations

---

## Overview

Add a batch execution system that allows:
- Submitting ordered action lists with dependencies
- Polling for progress
- Retrieving results when complete
- Model-orchestrated reorganization workflows

## Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Persistence | In-memory | MCP servers restart frequently; simplicity wins |
| Failure handling | Smart: independent continue, dependent skip | Template refs create implicit dependencies |
| Dependencies | Template syntax `{{actions[id].result.path}}` | Enables create-then-organize workflows |

---

## Architecture

```
submit_batch → BatchQueue (in-memory) → BatchWorker → executeAction → existing tools
                    ↑                                        ↓
              get_batch_status ←──────────────────────── results
```

**Flow:**
1. Client calls `submit_batch` with action list
2. BatchQueue validates, builds dependency graph, returns batchId immediately
3. BatchWorker executes actions via `setImmediate` (non-blocking)
4. Client polls `get_batch_status` until complete
5. Client calls `get_batch_results` for full output

---

## New Files

### `src/queue/` - Core Queue System

#### `types.ts`
Zod schemas and TypeScript interfaces:

```typescript
// Action schema (discriminated union by type)
const ActionSchema = z.object({
  id: z.string(),           // Unique within batch
  type: z.enum([...]),      // Supported action types
  dependsOn: z.array(z.string()).optional(),
  params: z.record(z.any()) // Supports template syntax
});

// Batch schema
const BatchSchema = z.object({
  name: z.string().optional(),
  actions: z.array(ActionSchema).min(1).max(100),
  stopOnFirstFailure: z.boolean().default(false),
  timeoutMs: z.number().default(300000)  // 5 min
});

// State interfaces
interface ActionState {
  id, type, status, params, resolvedParams?,
  dependsOn, result?, error?, startedAt?, completedAt?
}

interface BatchState {
  id, name?, status, actions: Map<string, ActionState>,
  actionOrder: string[],  // Topologically sorted
  progress: { total, completed, failed, skipped },
  createdAt, startedAt?, completedAt?
}
```

#### `templateResolver.ts`
Parse and resolve template references:

```typescript
// Syntax: {{actions[<id>].result.<path>}}
// Examples:
//   {{actions[create-doc].result.uuid}} → "ABC-123"
//   {{actions[search].result.results[0].uuid}} → "XYZ-789"

function resolveTemplates(params, context): { resolved, errors }
function extractTemplateDependencies(params): string[]  // For implicit deps
```

#### `actionExecutors.ts`
Map action types to existing tool.run() functions:

```typescript
const actionExecutors: Record<string, Tool> = {
  create_record: createRecordTool,
  move_record: moveRecordTool,
  add_tags: addTagsTool,
  // ... all supported types
};

function executeAction(type, params): Promise<Result>
```

**Supported action types:**
- **Create/Modify:** `create_record`, `move_record`, `duplicate_record`, `delete_record`, `rename_record`, `convert_record`, `replicate_record`, `update_record_content`
- **Metadata:** `add_tags`, `remove_tags`, `set_record_properties`
- **AI (native DEVONthink LLM):** `ask_ai_about_documents`, `create_summary_document`
- **Query:** `search`, `classify`

#### `BatchQueue.ts`
Singleton queue manager:

```typescript
class BatchQueue {
  private batches: Map<string, BatchState>;

  submitBatch(input): { batchId, errors? }
  getBatch(batchId): BatchState | undefined
  listBatches(filter?): BatchState[]
  cancelBatch(batchId): { success, error? }
  updateAction(batchId, actionId, update): void

  // Internal
  private validateBatch(input): { errors }
  private topologicalSort(actions): string[] | null  // null = cycle
  private cleanup(): void  // Remove old completed batches
}
```

#### `BatchWorker.ts`
Background execution engine:

```typescript
class BatchWorker {
  startBatch(batchId): void  // Kicks off processing

  // Internal (uses setImmediate for non-blocking)
  private processNextAction(batchId): void
  private findNextAction(batch): string | null  // Next ready action
  private checkDependencies(batch, action): "ready" | "waiting" | "blocked"
  private executeActionWithDependencies(batch, actionId): void
  private skipRemainingActions(batch, failedActionId): void  // Skip dependents
}
```

---

### `src/tools/batch/` - MCP Tools

#### `submitBatch.ts`
```typescript
// Tool: submit_batch
// Input: BatchSchema
// Returns: { success, batchId, actionCount } or { success: false, errors }
// Starts worker immediately after queuing
```

#### `getBatchStatus.ts`
```typescript
// Tool: get_batch_status
// Input: { batchId }
// Returns: { status, progress: {total, completed, failed, skipped, pending}, actions: [...] }
```

#### `getBatchResults.ts`
```typescript
// Tool: get_batch_results
// Input: { batchId, includeParams?: boolean }
// Returns: Full results with action outputs, errors, durations
```

#### `cancelBatch.ts`
```typescript
// Tool: cancel_batch
// Input: { batchId }
// Returns: { success, actionsCompleted, actionsCancelled }
```

#### `listBatches.ts`
```typescript
// Tool: list_batches
// Input: { status?: enum, limit?: number }
// Returns: { batches: [...summaries] }
```

---

## File Modifications

### `src/devonthink.ts`

```typescript
// Add imports
import { submitBatchTool } from "./tools/batch/submitBatch.js";
import { getBatchStatusTool } from "./tools/batch/getBatchStatus.js";
import { getBatchResultsTool } from "./tools/batch/getBatchResults.js";
import { cancelBatchTool } from "./tools/batch/cancelBatch.js";
import { listBatchesTool } from "./tools/batch/listBatches.js";
import { BatchQueue } from "./queue/BatchQueue.js";

// Add to tools array
const tools: Tool[] = [
  // ... existing tools ...
  submitBatchTool,
  getBatchStatusTool,
  getBatchResultsTool,
  cancelBatchTool,
  listBatchesTool,
];

// Update cleanup
return {
  server,
  cleanup: async () => {
    BatchQueue.getInstance().shutdown();
  },
};
```

---

## Failure Handling

### Scenarios

1. **Independent action fails:** Other independent actions continue
2. **Dependent action's dependency fails:** Dependent marked "skipped" with reason
3. **Template resolution fails:** Action fails, all dependents skip
4. **Batch timeout exceeded:** All pending/running marked failed

### Error Response Example

```json
{
  "success": false,
  "status": "failed",
  "summary": { "total": 5, "completed": 2, "failed": 1, "skipped": 2 },
  "actions": [
    { "id": "a1", "status": "completed", "result": {...} },
    { "id": "a2", "status": "completed", "result": {...} },
    { "id": "a3", "status": "failed", "error": "Record not found" },
    { "id": "a4", "status": "skipped", "error": "Dependency 'a3' failed" },
    { "id": "a5", "status": "skipped", "error": "Dependency 'a3' failed" }
  ]
}
```

---

## Usage Examples

### Example 1: Create and Organize

```json
{
  "name": "Create meeting notes with tags",
  "actions": [
    {
      "id": "create",
      "type": "create_record",
      "params": {
        "name": "Meeting Notes 2025-01-01",
        "type": "markdown",
        "content": "# Meeting\n\n## Attendees\n- Alice\n- Bob"
      }
    },
    {
      "id": "tag",
      "type": "add_tags",
      "params": {
        "uuid": "{{actions[create].result.uuid}}",
        "tags": ["meeting", "2025"]
      }
    },
    {
      "id": "move",
      "type": "move_record",
      "dependsOn": ["tag"],
      "params": {
        "uuid": "{{actions[create].result.uuid}}",
        "destinationGroupUuid": "ARCHIVE-GROUP-UUID"
      }
    }
  ]
}
```

### Example 2: AI Summary Workflow

```json
{
  "name": "Summarize and archive invoices",
  "actions": [
    {
      "id": "search",
      "type": "search",
      "params": { "query": "kind:pdf name:invoice created:#7days", "limit": 20 }
    },
    {
      "id": "summarize",
      "type": "create_summary_document",
      "dependsOn": ["search"],
      "params": {
        "documentUuids": "{{actions[search].result.results}}",
        "summaryType": "markdown",
        "customTitle": "Invoice Summary - Week of Jan 1"
      }
    }
  ]
}
```

### Example 3: Bulk Reorganization

```json
{
  "name": "Classify and move documents",
  "actions": [
    {
      "id": "classify-1",
      "type": "classify",
      "params": { "uuid": "DOC-UUID-1" }
    },
    {
      "id": "move-1",
      "type": "move_record",
      "dependsOn": ["classify-1"],
      "params": {
        "uuid": "DOC-UUID-1",
        "destinationGroupUuid": "{{actions[classify-1].result.proposals[0].uuid}}"
      }
    }
  ]
}
```

---

## Implementation Order

1. **`src/queue/types.ts`** - Schemas and interfaces
2. **`src/queue/templateResolver.ts`** - Template parsing
3. **`src/queue/actionExecutors.ts`** - Action-to-tool mapping
4. **`src/queue/BatchQueue.ts`** - Queue manager
5. **`src/queue/BatchWorker.ts`** - Execution engine
6. **`src/tools/batch/submitBatch.ts`** - Submit tool
7. **`src/tools/batch/getBatchStatus.ts`** - Status tool
8. **`src/tools/batch/getBatchResults.ts`** - Results tool
9. **`src/tools/batch/cancelBatch.ts`** - Cancel tool
10. **`src/tools/batch/listBatches.ts`** - List tool
11. **`src/devonthink.ts`** - Register tools
12. **Tests** - Unit and integration tests
13. **CLAUDE.md** - Update documentation

---

## Checklist Before Completion

- [ ] All new files follow existing patterns (DevonThinkTool base or traditional)
- [ ] Zod schemas use `.strict()` and `.describe()`
- [ ] Return format: `{ success: boolean, error?: string, ...data }`
- [ ] `npm run format:check` passes
- [ ] `npm test` passes
- [ ] `npm run build` passes
- [ ] CLAUDE.md updated with new tools

---

## Notes

- DEVONthink's AI is accessed via native JXA (`getChatResponseForMessage`, `summarizeContentsOf`) - no external API setup needed
- JXA operations are blocking but worker uses `setImmediate` to keep Node.js responsive
- Queue auto-cleans completed batches after 1 hour
- Max 100 actions per batch, max 100 batches in memory
