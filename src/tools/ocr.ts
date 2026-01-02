import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { Tool, ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { executeJxa } from "../applescript/execute.js";
import { escapeStringForJXA } from "../utils/escapeString.js";

const ToolInputSchema = ToolSchema.shape.inputSchema;
type ToolInput = z.infer<typeof ToolInputSchema>;

const OcrSchema = z
  .object({
    file: z
      .string()
      .describe(
        "POSIX path or file URL of the PDF document or image file to OCR (e.g., '~/Downloads/scan.pdf' or '/Users/me/Documents/image.jpg')",
      ),
    parentGroupUuid: z
      .string()
      .optional()
      .describe(
        "UUID of the destination group (optional, uses incoming group or group selector if not specified)",
      ),
    fileType: z
      .enum(["PDF document", "RTF", "webarchive", "Word document"])
      .optional()
      .describe(
        "Output file type after OCR conversion (optional, uses DEVONthink settings default which produces searchable PDF)",
      ),
    databaseName: z
      .string()
      .optional()
      .describe("Database to create the OCR'd record in (optional, defaults to current)"),
    waitingForReply: z
      .boolean()
      .optional()
      .default(true)
      .describe(
        "Wait for reply (default: true) or perform the OCR in the background. Set to false for large files.",
      ),
  })
  .strict();

type OcrInput = z.infer<typeof OcrSchema>;

interface OcrResult {
  success: boolean;
  error?: string;
  recordId?: number;
  name?: string;
  path?: string;
  location?: string;
  uuid?: string;
  type?: string;
}

const ocr = async (input: OcrInput): Promise<OcrResult> => {
  const { file, parentGroupUuid, fileType, databaseName, waitingForReply = true } = input;

  // Escape strings for safe JXA interpolation
  const escapedFile = escapeStringForJXA(file);
  const escapedParentGroupUuid = parentGroupUuid ? escapeStringForJXA(parentGroupUuid) : "";
  const escapedFileType = fileType ? escapeStringForJXA(fileType) : "";
  const escapedDatabaseName = databaseName ? escapeStringForJXA(databaseName) : "";

  const script = `
    (() => {
      const theApp = Application("DEVONthink");
      theApp.includeStandardAdditions = true;

      try {
        // Build options object using bracket notation for JXA compatibility
        // file is a named parameter inside options per DEVONthink API
        const options = {};
        options["file"] = "${escapedFile}";

        // Determine destination group
        if ("${escapedParentGroupUuid}") {
          const destinationGroup = theApp.getRecordWithUuid("${escapedParentGroupUuid}");
          if (!destinationGroup) {
            const errorResult = {};
            errorResult["success"] = false;
            errorResult["error"] = "Parent group with UUID not found: ${escapedParentGroupUuid}";
            return JSON.stringify(errorResult);
          }
          options["to"] = destinationGroup;
        } else if ("${escapedDatabaseName}") {
          // If database specified but no group, use that database's incoming group
          const databases = theApp.databases();
          let targetDb = null;
          for (let i = 0; i < databases.length; i++) {
            if (databases[i].name() === "${escapedDatabaseName}") {
              targetDb = databases[i];
              break;
            }
          }
          if (!targetDb) {
            const errorResult = {};
            errorResult["success"] = false;
            errorResult["error"] = "Database not found: ${escapedDatabaseName}";
            return JSON.stringify(errorResult);
          }
          options["to"] = targetDb.incomingGroup();
        }

        // Set file type if specified
        if ("${escapedFileType}") {
          options["fileType"] = "${escapedFileType}";
        }

        // Set waiting for reply
        options["waitingForReply"] = ${waitingForReply};

        // Perform OCR
        const newRecord = theApp.ocr(options);

        if (newRecord) {
          const result = {};
          result["success"] = true;
          result["recordId"] = newRecord.id();
          result["name"] = newRecord.name();
          result["path"] = newRecord.path();
          result["location"] = newRecord.location();
          result["uuid"] = newRecord.uuid();
          result["type"] = newRecord.type();
          return JSON.stringify(result);
        } else {
          const errorResult = {};
          errorResult["success"] = false;
          errorResult["error"] = "OCR operation did not return a record. The file may still be processing in the background.";
          return JSON.stringify(errorResult);
        }
      } catch (error) {
        const errorResult = {};
        errorResult["success"] = false;
        errorResult["error"] = error.toString();
        return JSON.stringify(errorResult);
      }
    })();
  `;

  return await executeJxa<OcrResult>(script);
};

export const ocrTool: Tool = {
  name: "ocr",
  description:
    'Import a PDF document or image into DEVONthink with OCR (Optical Character Recognition). Creates a searchable version of the document in DEVONthink.\n\nExample:\n{\n  "file": "~/Downloads/scan.pdf"\n}\n\nExample with options:\n{\n  "file": "/Users/me/Documents/receipt.jpg",\n  "fileType": "PDF document (searchable)",\n  "parentGroupUuid": "1234-5678-90AB-CDEF"\n}',
  inputSchema: zodToJsonSchema(OcrSchema) as ToolInput,
  run: ocr,
};
