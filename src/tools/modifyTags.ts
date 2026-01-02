import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { Tool, ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { executeJxa } from "../applescript/execute.js";
import { escapeStringForJXA, isJXASafeString } from "../utils/escapeString.js";
import { getRecordLookupHelpers } from "../utils/jxaHelpers.js";

const ToolInputSchema = ToolSchema.shape.inputSchema;
type ToolInput = z.infer<typeof ToolInputSchema>;

const ModifyTagsSchema = z
	.object({
		uuid: z.string().describe("UUID of the record to modify tags on"),
		replace: z
			.array(z.string())
			.optional()
			.describe("Replace all tags with this array (use [] to clear). If specified, becomes the base before add/remove."),
		add: z
			.array(z.string())
			.optional()
			.describe("Tags to add (appended to existing or to replace base)"),
		remove: z
			.array(z.string())
			.optional()
			.describe("Tags to remove (from existing or from replace+add result)"),
	})
	.strict()
	.refine(
		(data) => data.replace !== undefined || data.add !== undefined || data.remove !== undefined,
		{ message: "At least one of 'replace', 'add', or 'remove' must be specified" }
	);

type ModifyTagsInput = z.infer<typeof ModifyTagsSchema>;

interface ModifyTagsResult {
	success: boolean;
	error?: string;
	previousTags?: string[];
	newTags?: string[];
}

const modifyTags = async (input: ModifyTagsInput): Promise<ModifyTagsResult> => {
	const { uuid, replace, add, remove } = input;

	// Validate UUID
	if (!isJXASafeString(uuid)) {
		return { success: false, error: "UUID contains invalid characters" };
	}

	// Validate all tag strings
	const allTags = [...(replace || []), ...(add || []), ...(remove || [])];
	for (const tag of allTags) {
		if (!isJXASafeString(tag)) {
			return { success: false, error: `Tag "${tag}" contains invalid characters` };
		}
	}

	const script = `
    (() => {
      const theApp = Application("DEVONthink");
      theApp.includeStandardAdditions = true;

      ${getRecordLookupHelpers()}

      try {
        const lookupResult = getRecord(theApp, { uuid: "${escapeStringForJXA(uuid)}" });

        if (!lookupResult.record) {
          return JSON.stringify({
            success: false,
            error: "Record not found: ${escapeStringForJXA(uuid)}"
          });
        }

        const record = lookupResult.record;
        const previousTags = record.tags() || [];

        // Processing order: replace → add → remove
        let newTags;

        // Step 1: Start with replace or existing tags
        const replaceArray = ${JSON.stringify(replace)};
        if (replaceArray !== null && replaceArray !== undefined) {
          newTags = [...replaceArray];
        } else {
          newTags = [...previousTags];
        }

        // Step 2: Add tags (avoid duplicates)
        const addArray = ${JSON.stringify(add)} || [];
        for (const tag of addArray) {
          if (!newTags.includes(tag)) {
            newTags.push(tag);
          }
        }

        // Step 3: Remove tags
        const removeArray = ${JSON.stringify(remove)} || [];
        newTags = newTags.filter(tag => !removeArray.includes(tag));

        // Apply the new tags
        record.tags = newTags;

        return JSON.stringify({
          success: true,
          previousTags: previousTags,
          newTags: newTags
        });
      } catch (error) {
        return JSON.stringify({
          success: false,
          error: error.toString()
        });
      }
    })();
  `;

	return await executeJxa<ModifyTagsResult>(script);
};

export const modifyTagsTool: Tool = {
	name: "modify_tags",
	description: `Modify tags on a DEVONthink record with flexible options.

**Modes:**
- Additive: Use 'add' and/or 'remove' to modify existing tags
- Replace: Use 'replace' to set exact tags (use [] to clear all)
- Combined: 'replace' sets base, then 'add'/'remove' applied

**Processing order:** replace → add → remove

**Examples:**

Add tags:
{ "uuid": "...", "add": ["new-tag"] }

Remove tags:
{ "uuid": "...", "remove": ["old-tag"] }

Replace all tags:
{ "uuid": "...", "replace": ["exact", "set"] }

Clear all tags:
{ "uuid": "...", "replace": [] }

Replace then modify:
{ "uuid": "...", "replace": ["a", "b"], "add": ["c"], "remove": ["a"] }
→ Result: ["b", "c"]`,
	inputSchema: zodToJsonSchema(ModifyTagsSchema) as ToolInput,
	run: modifyTags,
};
