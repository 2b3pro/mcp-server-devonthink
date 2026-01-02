import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { Tool, ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { executeJxa } from "../applescript/execute.js";
import { escapeStringForJXA } from "../utils/escapeString.js";

const ToolInputSchema = ToolSchema.shape.inputSchema;
type ToolInput = z.infer<typeof ToolInputSchema>;

const ConvertImageSchema = z
	.object({
		uuid: z.string().describe("UUID of the record containing an image to convert"),
		parentGroupUuid: z
			.string()
			.optional()
			.describe(
				"UUID of the destination group (optional, defaults to the same group as the input record)",
			),
		fileType: z
			.enum(["PDF document", "RTF", "webarchive", "Word document"])
			.optional()
			.describe(
				"Output file type after OCR conversion (optional, uses DEVONthink settings default which produces searchable PDF)",
			),
		waitingForReply: z
			.boolean()
			.optional()
			.default(true)
			.describe(
				"Wait for reply (default: true) or perform the conversion in the background. Set to false for large files.",
			),
	})
	.strict();

type ConvertImageInput = z.infer<typeof ConvertImageSchema>;

interface ConvertImageResult {
	success: boolean;
	error?: string;
	recordId?: number;
	name?: string;
	path?: string;
	location?: string;
	uuid?: string;
	type?: string;
}

const convertImage = async (input: ConvertImageInput): Promise<ConvertImageResult> => {
	const { uuid, parentGroupUuid, fileType, waitingForReply = true } = input;

	// Escape strings for safe JXA interpolation
	const escapedUuid = escapeStringForJXA(uuid);
	const escapedParentGroupUuid = parentGroupUuid ? escapeStringForJXA(parentGroupUuid) : "";
	const escapedFileType = fileType ? escapeStringForJXA(fileType) : "";

	const script = `
    (() => {
      const theApp = Application("DEVONthink");
      theApp.includeStandardAdditions = true;

      try {
        // Get the source record
        const sourceRecord = theApp.getRecordWithUuid("${escapedUuid}");
        if (!sourceRecord) {
          const errorResult = {};
          errorResult["success"] = false;
          errorResult["error"] = "Record not found with UUID: ${escapedUuid}";
          return JSON.stringify(errorResult);
        }

        // Build options object using bracket notation for JXA compatibility
        // record is a named parameter inside options per DEVONthink API
        const options = {};
        options["record"] = sourceRecord;

        // Determine destination group if specified
        if ("${escapedParentGroupUuid}") {
          const destinationGroup = theApp.getRecordWithUuid("${escapedParentGroupUuid}");
          if (!destinationGroup) {
            const errorResult = {};
            errorResult["success"] = false;
            errorResult["error"] = "Destination group with UUID not found: ${escapedParentGroupUuid}";
            return JSON.stringify(errorResult);
          }
          options["to"] = destinationGroup;
        }

        // Set file type if specified
        if ("${escapedFileType}") {
          options["fileType"] = "${escapedFileType}";
        }

        // Set waiting for reply
        options["waitingForReply"] = ${waitingForReply};

        // Perform the conversion with OCR
        const newRecord = theApp.convertImage(options);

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
          errorResult["error"] = "Convert image operation did not return a record. The file may still be processing in the background.";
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

	return await executeJxa<ConvertImageResult>(script);
};

export const convertImageTool: Tool = {
	name: "convert_image",
	description:
		'Convert an existing DEVONthink record containing an image to a new record with OCR applied. Creates a searchable version of the image document.\n\nExample:\n{\n  "uuid": "1234-5678-90AB-CDEF"\n}\n\nExample with options:\n{\n  "uuid": "1234-5678-90AB-CDEF",\n  "fileType": "PDF document (searchable)",\n  "parentGroupUuid": "FEDC-BA09-8765-4321"\n}',
	inputSchema: zodToJsonSchema(ConvertImageSchema) as ToolInput,
	run: convertImage,
};
