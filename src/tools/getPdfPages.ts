import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { Tool, ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { executeJxa } from "../applescript/execute.js";
import { escapeStringForJXA, isJXASafeString } from "../utils/escapeString.js";
import { getRecordLookupHelpers } from "../utils/jxaHelpers.js";
import { pdf } from "pdf-to-img";
import { readFile } from "fs/promises";

const ToolInputSchema = ToolSchema.shape.inputSchema;
type ToolInput = z.infer<typeof ToolInputSchema>;

const GetPdfPagesSchema = z
	.object({
		uuid: z.string().describe("UUID of the PDF record to extract pages from"),
		startPage: z
			.number()
			.int()
			.min(1)
			.default(1)
			.describe("First page to extract (1-indexed, default: 1)"),
		endPage: z
			.number()
			.int()
			.min(1)
			.default(3)
			.describe("Last page to extract (1-indexed, default: 3)"),
		scale: z
			.number()
			.min(0.5)
			.max(3)
			.default(1.5)
			.describe("Scale factor for rendering (0.5-3, default: 1.5 for good quality)"),
		format: z
			.enum(["png", "jpeg"])
			.default("png")
			.describe("Output image format (default: png)"),
		databaseName: z.string().optional().describe("Database name (optional)"),
	})
	.strict();

type GetPdfPagesInput = z.infer<typeof GetPdfPagesSchema>;

interface PageImage {
	page: number;
	base64: string;
	mimeType: string;
}

interface GetPdfPagesResult {
	success: boolean;
	error?: string;
	pages?: PageImage[];
	totalPages?: number;
	extractedRange?: string;
}

interface RecordMetadata {
	success: boolean;
	error?: string;
	recordType?: string;
	path?: string;
	name?: string;
}

const getPdfPages = async (input: GetPdfPagesInput): Promise<GetPdfPagesResult> => {
	const { uuid, startPage = 1, endPage = 3, scale = 1.5, format = "png", databaseName } = input;

	// Validate inputs
	if (!isJXASafeString(uuid)) {
		return { success: false, error: "UUID contains invalid characters" };
	}
	if (databaseName && !isJXASafeString(databaseName)) {
		return { success: false, error: "Database name contains invalid characters" };
	}
	if (startPage > endPage) {
		return { success: false, error: "startPage must be less than or equal to endPage" };
	}

	// Step 1: Get record metadata from DEVONthink (type, path)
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
        const name = record.name();

        return JSON.stringify({
          success: true,
          recordType: recordType,
          path: path,
          name: name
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

	// Verify it's a PDF
	if (recordType !== "PDF document") {
		return {
			success: false,
			error: `Record is not a PDF document (type: ${recordType})`,
		};
	}

	if (!path) {
		return { success: false, error: "Could not get file path for PDF" };
	}

	// Step 2: Convert PDF pages to images
	try {
		const pdfBuffer = await readFile(path);
		const pages: PageImage[] = [];
		let totalPages = 0;

		// pdf-to-img returns an async iterator
		const document = await pdf(pdfBuffer, { scale });

		let pageNum = 0;
		for await (const image of document) {
			pageNum++;
			totalPages = pageNum;

			// Only extract pages in the requested range
			if (pageNum >= startPage && pageNum <= endPage) {
				const base64 = image.toString("base64");
				pages.push({
					page: pageNum,
					base64,
					mimeType: format === "png" ? "image/png" : "image/jpeg",
				});
			}

			// Stop early if we've passed the end page
			if (pageNum > endPage) {
				// We need to continue iterating to get total page count
				// but we don't need to process the images
				continue;
			}
		}

		// Adjust endPage if PDF has fewer pages
		const actualEndPage = Math.min(endPage, totalPages);

		return {
			success: true,
			pages,
			totalPages,
			extractedRange: `${startPage}-${actualEndPage}`,
		};
	} catch (error) {
		return {
			success: false,
			error: `Failed to convert PDF pages: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
};

export const getPdfPagesTool: Tool = {
	name: "get_pdf_pages",
	description:
		'Extract specific pages from a PDF as base64-encoded images for multimodal model analysis. Returns images that can be directly sent to vision-capable models.\n\nExample:\n{\n  "uuid": "1234-5678-90AB-CDEF",\n  "startPage": 1,\n  "endPage": 3\n}\n\nExample with options:\n{\n  "uuid": "1234-5678-90AB-CDEF",\n  "startPage": 1,\n  "endPage": 5,\n  "scale": 2,\n  "format": "png"\n}',
	inputSchema: zodToJsonSchema(GetPdfPagesSchema) as ToolInput,
	run: getPdfPages,
};
