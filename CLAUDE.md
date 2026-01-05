# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build Commands

```bash
npm run build          # Compile TypeScript (also runs on npm install via prepare)
npm run format:check   # Check Biome formatting (CI will fail if not formatted)
npm run format         # Auto-fix formatting issues
npm test               # Run Vitest tests
npm run type-check     # TypeScript type checking without emit
npm run watch          # Watch mode for TypeScript compilation
npm start              # Run the compiled server
```

**Pre-commit checklist:** `npm run format:check && npm test && npm run build`

## Architecture Overview

This is an MCP (Model Context Protocol) server that exposes DEVONthink operations as tools. It uses JXA (JavaScript for Automation) to communicate with DEVONthink via macOS's osascript.

```
┌─────────────────────────────────────────────────────────────┐
│  MCP Client (Claude, etc.)                                  │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│  src/devonthink.ts - MCP Server                             │
│  - Creates Server instance from @modelcontextprotocol/sdk   │
│  - Registers all tools from src/tools/                      │
│  - Handles tool calls and returns JSON results              │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│  src/tools/*.ts - Individual tool implementations           │
│  - Each tool defines a Zod schema for input validation      │
│  - Builds JXA script using helpers                          │
│  - Returns structured JSON result                           │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│  src/applescript/execute.ts - JXA Execution                 │
│  - Runs JXA via: osascript -l JavaScript -e '...'           │
│  - Parses JSON output, handles errors                       │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│  DEVONthink Application (via macOS Automation)              │
└─────────────────────────────────────────────────────────────┘
```

**Entry Points:**
- `src/index.ts` - StdioServerTransport (CLI usage)
- `src/sse.ts` - SSEServerTransport with Express (HTTP usage)

## Adding New Tools

Use the `createDevonThinkTool` factory from `src/tools/base/DevonThinkTool.ts`:

```typescript
import { z } from "zod";
import { createDevonThinkTool } from "./base/DevonThinkTool.js";

const MyToolSchema = z.object({
  param: z.string().describe("Description"),
}).strict();

export const myToolTool = createDevonThinkTool({
  name: "my_tool",
  description: "What it does",
  inputSchema: MyToolSchema,
  buildScript: (input, helpers) => {
    return helpers.wrapInTryCatch(`
      const theApp = Application("DEVONthink");
      theApp.includeStandardAdditions = true;

      const param = ${helpers.formatValue(input.param)};
      // ... operations ...

      const result = {};
      result["success"] = true;
      return JSON.stringify(result);
    `);
  }
});
```

Then register in `src/devonthink.ts` by importing and adding to the `tools` array.

**Available helpers:**
- `helpers.escapeString(str)` - Escape strings for JXA
- `helpers.formatValue(val)` - Format any value for JXA interpolation
- `helpers.wrapInTryCatch(code)` - Add error handling
- `helpers.buildDatabaseLookup(name?)` - Standard database lookup
- `helpers.buildRecordLookup(uuid?, id?, path?, dbName?)` - Standard record lookup

## JXA Interpreter Limitations (Critical)

The JXA interpreter has quirks that cause runtime errors if not followed:

### Never use ES6 object literal syntax

```javascript
// FAILS in JXA
const options = { uuid: someUuid, id: someId };
return { success: true };

// WORKS in JXA
const options = {};
options["uuid"] = someUuid;
options["id"] = someId;

const result = {};
result["success"] = true;
return result;
```

### Never use console.log

Console output goes to stderr and breaks MCP's JSON-RPC communication:

```javascript
// FAILS - causes MCP error
console.log("debug:", data);

// WORKS - return debug info in response
const result = {};
result["debug"] = data;
return JSON.stringify(result);
```

### DEVONthink objects can't be JSON.stringify'd directly

```javascript
// FAILS
const record = theApp.getRecordWithUuid("...");
return JSON.stringify(record);  // Returns undefined

// WORKS - extract properties first
const record = theApp.getRecordWithUuid("...");
const data = {};
data["id"] = record.id();
data["uuid"] = record.uuid();
data["name"] = record.name();
return JSON.stringify(data);
```

## DEVONthink API Patterns

### Record Identification Priority
1. **UUID** (best) - Globally unique, works across all databases
2. **ID + Database name** - Fast within a specific database
3. **DEVONthink path** - Internal path like `/Inbox/Doc.md` (NOT filesystem path)

### Search Query Syntax

```javascript
// Date filters
"created:Yesterday"
"created:#3days"
"created>=2025-07-14 created<=2025-07-21"

// Kind filters
"kind:pdf"
"kind:markdown"
"kind:!group"  // exclude groups

// Name searches
"name:foo"
"name:~thailand"  // contains

// Combined
"kind:pdf created:#3days name:~invoice"
```

**Non-working patterns:** `created:2024-01-01..2024-12-31`, `created:2024-*`

### Path Types (Critical Distinction)

**DEVONthink location path (correct):** `/Inbox/My Document.md`
- Found in "Path" column in DEVONthink or `location()` property

**Filesystem path (wrong):** `/Users/user/Databases/MyDB.dtBase2/Files.noindex/...`
- Internal storage detail, not recognized by DEVONthink API

## Reference

- DEVONthink JXA API: `docs/devonthink-javascript-2.md`
- Current tools: See imports in `src/devonthink.ts`
