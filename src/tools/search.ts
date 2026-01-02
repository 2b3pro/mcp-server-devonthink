import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { Tool, ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { executeJxa } from "../applescript/execute.js";
import {
	escapeSearchQuery,
	formatValueForJXA,
	isJXASafeString,
	escapeStringForJXA,
} from "../utils/escapeString.js";
import {
	getRecordLookupHelpers,
	getDatabaseHelper,
	isGroupHelper,
	versionHelper,
} from "../utils/jxaHelpers.js";

const ToolInputSchema = ToolSchema.shape.inputSchema;
type ToolInput = z.infer<typeof ToolInputSchema>;

const SearchSchema = z
	.object({
		query: z.string().describe("Search query string"),
		groupUuid: z.string().optional().describe("UUID of the group to search in (optional)"),
		groupId: z
			.number()
			.optional()
			.describe("ID of the group to search in (optional, requires databaseName)"),
		groupPath: z
			.string()
			.optional()
			.describe(
				"Database-relative path of the group to search in (e.g., '/Inbox', '/Projects/Archive'). MUST be used with databaseName parameter. Do NOT include the database name in the path.",
			),
		databaseName: z
			.string()
			.optional()
			.describe("Database name (optional, required when using groupId or groupPath)"),
		useCurrentGroup: z
			.boolean()
			.optional()
			.describe("Search in the currently selected group (optional)"),
		recordType: z
			.enum([
				"group",
				"markdown",
				"PDF",
				"bookmark",
				"formatted note",
				"txt",
				"rtf",
				"rtfd",
				"webarchive",
				"quicktime",
				"picture",
				"smart group",
			])
			.optional()
			.describe("Filter results by record type (optional)"),
		comparison: z
			.enum(["no case", "no umlauts", "fuzzy", "related"])
			.optional()
			.describe("Comparison type for the search (optional)"),
		excludeSubgroups: z
			.boolean()
			.optional()
			.describe("Exclude subgroups from the search (optional)"),
		limit: z.number().optional().describe("Maximum number of results to return (default: 50)"),
		offset: z
			.number()
			.min(0)
			.optional()
			.describe("Number of results to skip for pagination (default: 0)"),
		sortBy: z
			.enum(["name", "creationDate", "modificationDate", "size", "score"])
			.optional()
			.describe("Sort results by field (optional, default: relevance/score)"),
		sortOrder: z
			.enum(["asc", "desc"])
			.optional()
			.describe(
				"Sort order: 'asc' for ascending, 'desc' for descending (optional, default: desc)",
			),
	})
	.strict()
	.refine(
		(data) => {
			// If groupId is provided, databaseName must also be provided
			if (data.groupId !== undefined && !data.databaseName) {
				return false;
			}
			// If groupPath is provided, databaseName must also be provided
			if (data.groupPath && !data.databaseName) {
				return false;
			}
			// If useCurrentGroup is true, other group parameters should not be provided
			if (data.useCurrentGroup && (data.groupUuid || data.groupId || data.groupPath)) {
				return false;
			}
			return true;
		},
		{
			message:
				"databaseName is required when using groupId or groupPath; when useCurrentGroup is true, other group parameters should not be provided",
		},
	);

type SearchInput = z.infer<typeof SearchSchema>;

interface SearchResult {
	success: boolean;
	error?: string;
	results?: Array<{
		id: number;
		uuid: string;
		name: string;
		path: string;
		location: string;
		recordType: string;
		kind: string;
		score?: number;
		creationDate?: string;
		modificationDate?: string;
		tags?: string[];
		size?: number;
	}>;
	totalCount?: number;
	offset?: number;
	limit?: number;
	hasMore?: boolean;
}

const search = async (input: SearchInput): Promise<SearchResult> => {
	const {
		query,
		groupUuid,
		groupId,
		groupPath,
		databaseName,
		useCurrentGroup,
		recordType,
		comparison,
		excludeSubgroups,
		limit = 50,
		offset = 0,
		sortBy,
		sortOrder = "desc",
	} = input;

	// Validate inputs
	if (!isJXASafeString(query)) {
		return {
			success: false,
			error: "Search query contains invalid characters",
		};
	}

	if (groupUuid && !isJXASafeString(groupUuid)) {
		return {
			success: false,
			error: "Group UUID contains invalid characters",
		};
	}

	if (groupPath && !isJXASafeString(groupPath)) {
		return {
			success: false,
			error: "Group path contains invalid characters",
		};
	}

	if (databaseName && !isJXASafeString(databaseName)) {
		return {
			success: false,
			error: "Database name contains invalid characters",
		};
	}

	// Escape the search query
	const escapedQuery = escapeSearchQuery(query);

	const script = `
    (() => {
      const theApp = Application("DEVONthink");
      theApp.includeStandardAdditions = true;
      
      // Inject helper functions
      ${getRecordLookupHelpers()}
      ${getDatabaseHelper}
      ${isGroupHelper}
      ${versionHelper}
      
      try {
        // Define variables for lookup
        const pGroupUuid = ${groupUuid ? `"${escapeStringForJXA(groupUuid)}"` : "null"};
        const pGroupId = ${groupId !== undefined ? groupId : "null"};
        const pGroupPath = ${groupPath ? `"${escapeStringForJXA(groupPath)}"` : "null"};
        const pDatabaseName = ${databaseName ? `"${escapeStringForJXA(databaseName)}"` : "null"};
        const pUseCurrentGroup = ${useCurrentGroup === true};
        const pRecordType = ${formatValueForJXA(recordType)};
        const pComparison = ${formatValueForJXA(comparison)};
        const pExcludeSubgroups = ${excludeSubgroups !== undefined ? excludeSubgroups : "null"};
        const pLimit = ${limit};
        const pOffset = ${offset};
        const pSortBy = ${sortBy ? `"${sortBy}"` : "null"};
        const pSortOrder = "${sortOrder}";


        let searchScope;
        let targetDatabase;
        
        // Get target database
        targetDatabase = getDatabase(theApp, pDatabaseName);
        
        // Determine search scope
        if (pUseCurrentGroup) {
          searchScope = theApp.currentGroup();
          if (!searchScope) {
            return JSON.stringify({ success: false, error: "No group is currently selected in DEVONthink" });
          }
          if (!isGroup(searchScope)) {
            return JSON.stringify({ success: false, error: "Current selection is not a group. Type: " + searchScope.recordType() });
          }
        } else if (pGroupUuid || pGroupId || pGroupPath) {
          
          let lookupOptions;
          try {
            lookupOptions = {};
            lookupOptions["uuid"] = pGroupUuid;
            lookupOptions["id"] = pGroupId;
            lookupOptions["path"] = pGroupPath;
            lookupOptions["database"] = targetDatabase;
            // Don't stringify if it contains database object
            const safeOptions = {};
            safeOptions["uuid"] = lookupOptions["uuid"];
            safeOptions["id"] = lookupOptions["id"];
            safeOptions["path"] = lookupOptions["path"];
            safeOptions["hasDatabase"] = lookupOptions["database"] ? true : false;
          } catch (e) {
            return JSON.stringify({ success: false, error: "Error creating lookup options: " + e.toString() });
          }
          
          const lookupResult = getRecord(theApp, lookupOptions);
          
          // Don't try to stringify the record object
          
          if (!lookupResult.record) {
            let errorDetails = lookupResult.error || "Group not found";
            if (pGroupUuid) {
              errorDetails = "Group with UUID not found: " + pGroupUuid;
            } else if (pGroupId) {
              errorDetails = "Group with ID " + pGroupId + " not found in database '" + (targetDatabase ? targetDatabase.name() : 'Unknown') + "'";
            } else if (pGroupPath) {
              errorDetails = "Group at path not found: " + pGroupPath;
            }
            return JSON.stringify({ success: false, error: errorDetails });
          }
          
          searchScope = lookupResult.record;
          
          try {
            const isGroupResult = isGroup(searchScope);
            if (!isGroupResult) {
              const recordType = searchScope.recordType();
              return JSON.stringify({ success: false, error: "Specified record is not a group. Type: " + recordType });
            }
          } catch (e) {
            return JSON.stringify({ success: false, error: "Error checking if record is a group: " + e.toString() });
          }
        } else if (targetDatabase) {
          // User specified a database but no specific group
          // DEVONthink 4.1+ requires using database.root() instead of the database object
          searchScope = isVersion41OrLater(theApp) ? targetDatabase.root() : targetDatabase;
        } else {
          searchScope = null; // Search all databases
        }
        
        const searchOptions = {};
        if (searchScope) {
          searchOptions["in"] = searchScope;
        }
        if (pComparison) {
          searchOptions["comparison"] = pComparison;
        }
        if (pExcludeSubgroups !== null) {
          searchOptions["excludeSubgroups"] = pExcludeSubgroups;
        }
        
        
        let searchResults;
        try {
          searchResults = theApp.search("${escapedQuery}", searchOptions);
        } catch (e) {
          return JSON.stringify({ success: false, error: "Error executing search: " + e.toString() });
        }
        
        if (!searchResults || searchResults.length === 0) {
          const emptyResult = {};
          emptyResult["success"] = true;
          emptyResult["results"] = [];
          emptyResult["totalCount"] = 0;
          emptyResult["offset"] = pOffset;
          emptyResult["limit"] = pLimit;
          emptyResult["hasMore"] = false;
          return JSON.stringify(emptyResult);
        }
        
        let filteredResults = searchResults;
        if (pRecordType) {
          filteredResults = searchResults.filter(record => {
            try {
              return record.recordType() === pRecordType;
            } catch (e) {
              return false;
            }
          });
        }

        // Sort results if sortBy is specified
        if (pSortBy) {
          filteredResults.sort((a, b) => {
            try {
              let valA, valB;

              switch (pSortBy) {
                case "name":
                  valA = a.name() || "";
                  valB = b.name() || "";
                  break;
                case "creationDate":
                  valA = a.creationDate() ? a.creationDate().getTime() : 0;
                  valB = b.creationDate() ? b.creationDate().getTime() : 0;
                  break;
                case "modificationDate":
                  valA = a.modificationDate() ? a.modificationDate().getTime() : 0;
                  valB = b.modificationDate() ? b.modificationDate().getTime() : 0;
                  break;
                case "size":
                  valA = a.size() || 0;
                  valB = b.size() || 0;
                  break;
                case "score":
                  try {
                    valA = a.score ? a.score() : 0;
                    valB = b.score ? b.score() : 0;
                  } catch (e) {
                    valA = 0;
                    valB = 0;
                  }
                  break;
                default:
                  return 0;
              }

              // Handle string comparison
              if (typeof valA === "string" && typeof valB === "string") {
                const cmp = valA.localeCompare(valB);
                return pSortOrder === "asc" ? cmp : -cmp;
              }

              // Handle numeric comparison
              if (pSortOrder === "asc") {
                return valA - valB;
              } else {
                return valB - valA;
              }
            } catch (e) {
              return 0;
            }
          });
        }

        const limitedResults = filteredResults.slice(pOffset, pOffset + pLimit);
        
        const results = limitedResults.map((record, index) => {
          try {
            const result = {};
            result["id"] = record.id();
            result["uuid"] = record.uuid();
            result["name"] = record.name();
            result["path"] = record.path();
            result["location"] = record.location();
            result["recordType"] = record.recordType();
            result["kind"] = record.kind();
            result["creationDate"] = record.creationDate() ? record.creationDate().toString() : null;
            result["modificationDate"] = record.modificationDate() ? record.modificationDate().toString() : null;
            result["tags"] = record.tags();
            result["size"] = record.size();
            
            try {
              if (record.score && record.score() !== undefined) {
                result["score"] = record.score();
              }
            } catch (e) {}
            
            return result;
          } catch (e) {
            throw e;
          }
        });
        
        const response = {};
        response["success"] = true;
        response["results"] = results;
        response["totalCount"] = filteredResults.length;
        response["offset"] = pOffset;
        response["limit"] = pLimit;
        response["hasMore"] = (pOffset + pLimit) < filteredResults.length;
        return JSON.stringify(response);
      } catch (error) {
        return JSON.stringify({ success: false, error: error.toString() });
      }
    })();
  `;

	return await executeJxa<SearchResult>(script);
};

export const searchTool: Tool = {
	name: "search",
	description: `Search DEVONthink records with pagination support. Examples: {"query": "invoice"} or {"query": "project review", "groupPath": "/Meetings", "databaseName": "MyDB", "limit": 20, "offset": 40}. Returns totalCount, hasMore for pagination. Note: groupPath requires databaseName and must be database-relative (e.g., "/Meetings" not "/MyDB/Meetings").`,
	inputSchema: zodToJsonSchema(SearchSchema) as ToolInput,
	run: search,
};
