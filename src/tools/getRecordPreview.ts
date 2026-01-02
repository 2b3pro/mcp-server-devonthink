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
			.describe("Maximum characters to return (default: 3000, ~1-2 pages)"),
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

interface RecordMetadata {
	success: boolean;
	error?: string;
	recordType?: string;
	path?: string;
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

        // Verify database if specified
        const pDatabaseName = ${databaseName ? `"${escapeStringForJXA(databaseName)}"` : "null"};
        if (pDatabaseName && record.database().name() !== pDatabaseName) {
          return JSON.stringify({
            success: false,
            error: "Record not found in specified database"
          });
        }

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

	const metadata = await executeJxa<RecordMetadata>(metadataScript);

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
			fullText = cleanPdfText(pdfData.text);
		} catch (pdfError) {
			// Fallback to DevonThink's plainText if pdf-parse fails
			const rawText = await getPlainTextFromDT(uuid);
			fullText = cleanPdfText(rawText);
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
		recordType,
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

// Helper: Clean up PDF extraction artifacts
function cleanPdfText(text: string): string {
	// Step 1: Fix single-character-per-line patterns
	// Match sequences where single chars are separated by newlines
	const lines = text.split("\n");
	const cleanedLines: string[] = [];
	let singleCharBuffer: string[] = [];

	for (const line of lines) {
		const trimmed = line.trim();

		// Single character or empty line
		if (trimmed.length <= 1) {
			if (trimmed.length === 1) {
				singleCharBuffer.push(trimmed);
			} else if (singleCharBuffer.length > 0) {
				// Empty line breaks the sequence - flush buffer with space
				if (singleCharBuffer.length > 2) {
					cleanedLines.push(singleCharBuffer.join(""));
				} else {
					// Short sequences are probably intentional
					cleanedLines.push(...singleCharBuffer);
				}
				singleCharBuffer = [];
				cleanedLines.push("");
			} else {
				cleanedLines.push("");
			}
		} else {
			// Multi-char line - flush any buffered single chars first
			if (singleCharBuffer.length > 0) {
				if (singleCharBuffer.length > 2) {
					cleanedLines.push(singleCharBuffer.join(""));
				} else {
					cleanedLines.push(...singleCharBuffer);
				}
				singleCharBuffer = [];
			}
			cleanedLines.push(trimmed);
		}
	}

	// Flush remaining buffer
	if (singleCharBuffer.length > 0) {
		if (singleCharBuffer.length > 2) {
			cleanedLines.push(singleCharBuffer.join(""));
		} else {
			cleanedLines.push(...singleCharBuffer);
		}
	}

	let result = cleanedLines.join("\n");

	// Step 2: Collapse 3+ consecutive newlines to 2
	result = result.replace(/\n{3,}/g, "\n\n");

	// Step 3: Normalize multiple spaces to single space
	result = result.replace(/ {2,}/g, " ");

	// Step 4: Remove leading/trailing whitespace from each line
	result = result
		.split("\n")
		.map((l) => l.trim())
		.join("\n");

	// Step 5: Trim overall
	return result.trim();
}

export const getRecordPreviewTool: Tool = {
	name: "get_record_preview",
	description:
		'Get first N characters of document content for efficient title extraction and preview. Uses native PDF parsing for PDF files.\n\nExample:\n{\n  "uuid": "1234-5678-90AB-CDEF",\n  "maxChars": 3000\n}',
	inputSchema: zodToJsonSchema(GetRecordPreviewSchema) as ToolInput,
	run: getRecordPreview,
};
