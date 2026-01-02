import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { Tool, ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { executeJxa } from "../applescript/execute.js";
import { escapeStringForJXA, isJXASafeString } from "../utils/escapeString.js";

const ToolInputSchema = ToolSchema.shape.inputSchema;
type ToolInput = z.infer<typeof ToolInputSchema>;

const IndexPathSchema = z
	.object({
		path: z
			.string()
			.describe("The POSIX path or file URL of the file or folder to index"),
		parentGroupUuid: z
			.string()
			.optional()
			.describe("UUID of the destination group (optional, defaults to incoming group)"),
		databaseName: z
			.string()
			.optional()
			.describe("Database to index into (optional, defaults to current)"),
	})
	.strict();

type IndexPathInput = z.infer<typeof IndexPathSchema>;

interface IndexPathResult {
	success: boolean;
	error?: string;
	recordId?: number;
	name?: string;
	path?: string;
	location?: string;
	uuid?: string;
	indexed?: boolean;
	recordType?: string;
}

const indexPath = async (input: IndexPathInput): Promise<IndexPathResult> => {
	const { path, parentGroupUuid, databaseName } = input;

	// Validate string inputs
	if (!isJXASafeString(path)) {
		return { success: false, error: "Path contains invalid characters" };
	}
	if (parentGroupUuid && !isJXASafeString(parentGroupUuid)) {
		return { success: false, error: "Parent group UUID contains invalid characters" };
	}
	if (databaseName && !isJXASafeString(databaseName)) {
		return { success: false, error: "Database name contains invalid characters" };
	}

	const script = `
    (() => {
      const theApp = Application("DEVONthink");
      theApp.includeStandardAdditions = true;

      try {
        let targetDatabase;
        if (${databaseName ? `"${escapeStringForJXA(databaseName)}"` : '""'}) {
          const databases = theApp.databases();
          targetDatabase = databases.find(db => db.name() === "${databaseName ? escapeStringForJXA(databaseName) : ""}");
          if (!targetDatabase) {
            throw new Error("Database not found: ${databaseName ? escapeStringForJXA(databaseName) : ""}");
          }
        } else {
          targetDatabase = theApp.currentDatabase();
        }

        // Build options object
        const options = {};

        // Get the destination group
        if (${parentGroupUuid ? `"${escapeStringForJXA(parentGroupUuid)}"` : '""'}) {
          const destinationGroup = theApp.getRecordWithUuid("${parentGroupUuid ? escapeStringForJXA(parentGroupUuid) : ""}");
          if (!destinationGroup) {
            throw new Error("Parent group with UUID not found: ${parentGroupUuid ? escapeStringForJXA(parentGroupUuid) : ""}");
          }
          options.to = destinationGroup;
        } else {
          options.to = targetDatabase.incomingGroup();
        }

        // Index the file or folder (command is "index path" -> indexPath in JXA)
        const indexedRecord = theApp.indexPath("${escapeStringForJXA(path)}", options);

        if (indexedRecord) {
          return JSON.stringify({
            success: true,
            recordId: indexedRecord.id(),
            name: indexedRecord.name(),
            path: indexedRecord.path(),
            location: indexedRecord.location(),
            uuid: indexedRecord.uuid(),
            indexed: indexedRecord.indexed(),
            recordType: indexedRecord.recordType()
          });
        } else {
          return JSON.stringify({
            success: false,
            error: "Failed to index path"
          });
        }
      } catch (error) {
        return JSON.stringify({
          success: false,
          error: error.toString()
        });
      }
    })();
  `;

	return await executeJxa<IndexPathResult>(script);
};

export const indexPathTool: Tool = {
	name: "index_path",
	description:
		'Index a file or folder in DEVONthink, creating a reference to the original location on the filesystem (not a copy). The indexed record points to the file but does not import it into the database. Folders are indexed recursively including subfolders. Not supported by audit-proof databases.\n\nExample:\n{\n  "path": "/Users/me/Documents/report.pdf"\n}\n\nExample with destination:\n{\n  "path": "/Users/me/Projects/MyProject",\n  "parentGroupUuid": "XXXX-XXXX-XXXX",\n  "databaseName": "Work"\n}',
	inputSchema: zodToJsonSchema(IndexPathSchema) as ToolInput,
	run: indexPath,
};
