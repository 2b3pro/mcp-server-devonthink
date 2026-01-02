import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { Tool, ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { executeJxa } from "../applescript/execute.js";
import { escapeStringForJXA, isJXASafeString } from "../utils/escapeString.js";
import { getRecordLookupHelpers } from "../utils/jxaHelpers.js";

const ToolInputSchema = ToolSchema.shape.inputSchema;
type ToolInput = z.infer<typeof ToolInputSchema>;

const RevealRecordSchema = z
	.object({
		uuid: z.string().describe("UUID of the record to reveal in DEVONthink"),
	})
	.strict();

type RevealRecordInput = z.infer<typeof RevealRecordSchema>;

interface RevealRecordResult {
	success: boolean;
	error?: string;
	name?: string;
	uuid?: string;
}

const revealRecord = async (input: RevealRecordInput): Promise<RevealRecordResult> => {
	const { uuid } = input;

	// Validate string inputs
	if (!isJXASafeString(uuid)) {
		return { success: false, error: "UUID contains invalid characters" };
	}

	const script = `
    (() => {
      const theApp = Application("DEVONthink");
      theApp.includeStandardAdditions = true;

      // Inject helper functions
      ${getRecordLookupHelpers()}

      try {
        // Use the unified lookup function
        const lookupOptions = {
          uuid: "${escapeStringForJXA(uuid)}"
        };

        const lookupResult = getRecord(theApp, lookupOptions);

        if (!lookupResult.record) {
          return JSON.stringify({
            success: false,
            error: "Record with UUID ${escapeStringForJXA(uuid)} not found"
          });
        }

        const record = lookupResult.record;

        // Open a window for the record (reveals it in DEVONthink)
        theApp.openWindowFor({record: record});

        return JSON.stringify({
          success: true,
          name: record.name(),
          uuid: record.uuid()
        });
      } catch (error) {
        return JSON.stringify({
          success: false,
          error: error.toString()
        });
      }
    })();
  `;

	return await executeJxa<RevealRecordResult>(script);
};

export const revealRecordTool: Tool = {
	name: "reveal_record",
	description:
		'Reveals a record in DEVONthink by opening a window for it. Use this to show the user a specific document.\n\nExample:\n{\n  "uuid": "1234-5678-90AB-CDEF"\n}',
	inputSchema: zodToJsonSchema(RevealRecordSchema) as ToolInput,
	run: revealRecord,
};
