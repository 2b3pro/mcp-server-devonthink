# Enhancement: get_record_preview Tool

> Efficient content preview for title extraction and classification

---

## Problem

When classifying documents, we need to determine appropriate titles based on content. Currently:
- `get_record_content` returns **full document content**
- For large PDFs or text files, this is token-intensive
- Usually only first 1-2 pages needed for title extraction

## Solution

Add `get_record_preview` tool that returns first N characters of content efficiently.

---

## Specification

### Tool Definition

```typescript
{
  name: "get_record_preview",
  description: "Get first N characters of document content for efficient title extraction and preview. Uses native PDF parsing for PDF files.",
  inputSchema: {
    uuid: { type: "string", required: true, description: "UUID of the record" },
    maxChars: { type: "number", default: 3000, description: "Maximum characters to return (default: 3000, ~1-2 pages)" },
    databaseName: { type: "string", optional: true, description: "Database name (optional)" }
  }
}
```

### Response

```typescript
interface GetRecordPreviewResult {
  success: boolean;
  error?: string;
  preview?: string;        // Truncated content
  totalLength?: number;    // Full content length (for context)
  truncated?: boolean;     // Whether content was truncated
  recordType?: string;     // Document type (PDF, markdown, etc.)
}
```

---

## Implementation

### Dependencies

Add to `package.json`:
```json
{
  "dependencies": {
    "pdf-parse": "^1.1.1"
  }
}
```

### File: `src/tools/getRecordPreview.ts`

```typescript
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { Tool, ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { executeJxa } from "../applescript/execute.js";
import { escapeStringForJXA, isJXASafeString } from "../utils/escapeString.js";
import { getRecordLookupHelpers } from "../utils/jxaHelpers.js";
import pdf from "pdf-parse";
import { readFile } from "fs/promises";

const ToolInputSchema = ToolSchema.shape.inputSchema;
type ToolInput = z.infer<typeof ToolInputSchema>;

const GetRecordPreviewSchema = z
  .object({
    uuid: z.string().describe("UUID of the record to get preview from"),
    maxChars: z
      .number()
      .default(3000)
      .describe("Maximum characters to return (default: 3000)"),
    databaseName: z
      .string()
      .optional()
      .describe("Database name (optional)"),
  })
  .strict();

type GetRecordPreviewInput = z.infer<typeof GetRecordPreviewSchema>;

interface GetRecordPreviewResult {
  success: boolean;
  error?: string;
  preview?: string;
  totalLength?: number;
  truncated?: boolean;
  recordType?: string;
}

const getRecordPreview = async (input: GetRecordPreviewInput): Promise<GetRecordPreviewResult> => {
  const { uuid, maxChars = 3000, databaseName } = input;

  // Validate inputs
  if (!isJXASafeString(uuid)) {
    return { success: false, error: "UUID contains invalid characters" };
  }
  if (databaseName && !isJXASafeString(databaseName)) {
    return { success: false, error: "Database name contains invalid characters" };
  }

  // Step 1: Get record metadata from DevonThink (type, path)
  const metadataScript = `
    (() => {
      const theApp = Application("DEVONthink");
      theApp.includeStandardAdditions = true;

      ${getRecordLookupHelpers()}

      try {
        const lookupResult = getRecord(theApp, { uuid: "${escapeStringForJXA(uuid)}" });

        if (!lookupResult.record) {
          return JSON.stringify({ success: false, error: "Record not found" });
        }

        const record = lookupResult.record;
        const recordType = record.type();
        const path = record.path();

        return JSON.stringify({
          success: true,
          recordType: recordType,
          path: path
        });
      } catch (error) {
        return JSON.stringify({ success: false, error: error.toString() });
      }
    })();
  `;

  const metadata = await executeJxa<{ success: boolean; error?: string; recordType?: string; path?: string }>(metadataScript);

  if (!metadata.success) {
    return { success: false, error: metadata.error };
  }

  const { recordType, path } = metadata;

  // Step 2: Get content based on type
  let fullText: string;

  if (recordType === "PDF document" && path) {
    // Use pdf-parse for PDFs (more efficient, native parsing)
    try {
      const buffer = await readFile(path);
      const pdfData = await pdf(buffer);
      fullText = pdfData.text;
    } catch (pdfError) {
      // Fallback to DevonThink's plainText if pdf-parse fails
      fullText = await getPlainTextFromDT(uuid);
    }
  } else {
    // Use DevonThink's plainText for other types
    fullText = await getPlainTextFromDT(uuid);
  }

  // Step 3: Truncate and return
  const totalLength = fullText.length;
  const truncated = totalLength > maxChars;
  const preview = truncated ? fullText.slice(0, maxChars) : fullText;

  return {
    success: true,
    preview,
    totalLength,
    truncated,
    recordType
  };
};

// Helper: Get plainText from DevonThink via JXA
async function getPlainTextFromDT(uuid: string): Promise<string> {
  const script = `
    (() => {
      const theApp = Application("DEVONthink");
      const record = theApp.getRecordWithUuid("${escapeStringForJXA(uuid)}");
      return record ? record.plainText() : "";
    })();
  `;
  return await executeJxa<string>(script);
}

export const getRecordPreviewTool: Tool = {
  name: "get_record_preview",
  description:
    'Get first N characters of document content for efficient title extraction. Uses native PDF parsing for PDF files.\n\nExample:\n{\n  "uuid": "1234-5678-90AB-CDEF",\n  "maxChars": 3000\n}',
  inputSchema: zodToJsonSchema(GetRecordPreviewSchema) as ToolInput,
  run: getRecordPreview,
};
```

### Register Tool

In `src/devonthink.ts`, add:
```typescript
import { getRecordPreviewTool } from "./tools/getRecordPreview.js";

// In tools array:
tools.push(getRecordPreviewTool);
```

---

## Usage Examples

### Basic Preview
```json
{
  "uuid": "ABC123-DEF456",
  "maxChars": 3000
}
```

### Short Preview (for quick scan)
```json
{
  "uuid": "ABC123-DEF456",
  "maxChars": 500
}
```

### Response Example
```json
{
  "success": true,
  "preview": "Chapter 1: Introduction to Systems Thinking\n\nThis document explores the fundamental principles of...",
  "totalLength": 45230,
  "truncated": true,
  "recordType": "PDF document"
}
```

---

## Benefits

| Aspect | Before | After |
|--------|--------|-------|
| Token usage | Full document (~50K chars) | 3000 chars |
| PDF handling | DevonThink plainText (slow) | Native pdf-parse (fast) |
| Title extraction | Expensive | Efficient |
| Classification | Token-intensive | Lightweight |

---

## Testing

```typescript
// Test cases
describe("getRecordPreview", () => {
  it("should return truncated PDF content", async () => {
    const result = await getRecordPreview({ uuid: "pdf-uuid", maxChars: 1000 });
    expect(result.truncated).toBe(true);
    expect(result.preview?.length).toBeLessThanOrEqual(1000);
  });

  it("should return full content if under maxChars", async () => {
    const result = await getRecordPreview({ uuid: "short-doc-uuid", maxChars: 10000 });
    expect(result.truncated).toBe(false);
  });

  it("should handle markdown files", async () => {
    const result = await getRecordPreview({ uuid: "md-uuid" });
    expect(result.recordType).toBe("markdown");
  });
});
```

---

## Future Enhancements

1. **Page-based extraction**: For PDFs, option to get first N pages instead of chars
2. **Structured extraction**: Return title candidates separately (first heading, metadata title, etc.)
3. **OCR support**: For image-based PDFs, trigger OCR if plainText is empty

---

## Related

- Issue: Custom metadata support (Summary field)
- Tool: `get_record_content` (full content, for reference)
- Workflow: Classify.md (uses preview for naming decisions)
