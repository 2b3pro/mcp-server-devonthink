import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { Tool, ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { executeJxa } from "../applescript/execute.js";
import { escapeStringForJXA, isJXASafeString } from "../utils/escapeString.js";

const ToolInputSchema = ToolSchema.shape.inputSchema;
type ToolInput = z.infer<typeof ToolInputSchema>;

const ImportPathSchema = z
	.object({
		path: z.string().describe("The POSIX path or file URL of the file or folder to import"),
		name: z
			.string()
			.optional()
			.describe(
				"Custom name for the imported record (optional, uses original filename if not specified)",
			),
		parentGroupUuid: z
			.string()
			.optional()
			.describe("UUID of the destination group (optional, defaults to incoming group)"),
		databaseName: z
			.string()
			.optional()
			.describe("Database to import into (optional, defaults to current)"),
	})
	.strict();

type ImportPathInput = z.infer<typeof ImportPathSchema>;

interface ImportPathResult {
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

const importPath = async (input: ImportPathInput): Promise<ImportPathResult> => {
	const { path, name, parentGroupUuid, databaseName } = input;

	// Validate string inputs
	if (!isJXASafeString(path)) {
		return { success: false, error: "Path contains invalid characters" };
	}
	if (name && !isJXASafeString(name)) {
		return { success: false, error: "Name contains invalid characters" };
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

        // Add optional name parameter
        if (${name ? `"${escapeStringForJXA(name)}"` : '""'}) {
          options.name = "${name ? escapeStringForJXA(name) : ""}";
        }

        // Import the file or folder (command is "import path" -> importPath in JXA)
        const importedRecord = theApp.importPath("${escapeStringForJXA(path)}", options);

        if (importedRecord) {
          const result = {};
          result["success"] = true;
          result["recordId"] = importedRecord.id();
          result["name"] = importedRecord.name();
          result["path"] = importedRecord.path();
          result["location"] = importedRecord.location();
          result["uuid"] = importedRecord.uuid();
          result["indexed"] = importedRecord.indexed();
          result["recordType"] = importedRecord.recordType();
          return JSON.stringify(result);
        } else {
          const result = {};
          result["success"] = false;
          result["error"] = "Failed to import path";
          return JSON.stringify(result);
        }
      } catch (error) {
        const result = {};
        result["success"] = false;
        result["error"] = error.toString();
        return JSON.stringify(result);
      }
    })();
  `;

	return await executeJxa<ImportPathResult>(script);
};

export const importPathTool: Tool = {
	name: "import_path",
	description:
		'Import a file or folder into DEVONthink, copying it into the database. Unlike index_path which creates a reference, import_path creates an independent copy stored within the database. Folders are imported recursively including subfolders.\n\nExample:\n{\n  "path": "/Users/me/Documents/report.pdf"\n}\n\nExample with custom name:\n{\n  "path": "/Users/me/Downloads/scan.pdf",\n  "name": "Invoice 2024-001"\n}\n\nExample with destination:\n{\n  "path": "/Users/me/Projects/MyProject",\n  "parentGroupUuid": "XXXX-XXXX-XXXX",\n  "databaseName": "Work"\n}',
	inputSchema: zodToJsonSchema(ImportPathSchema) as ToolInput,
	run: importPath,
};
