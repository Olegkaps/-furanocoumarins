import { isEmpty } from "../shared/api";
import { cachedSearch } from "../shared/apiCache";
import {
  guardSearchPayload,
  reportSchemaSuspicion,
} from "../shared/schemaGuard";
import type { RuntimeMetadataColumn } from "../shared/runtimeMetadata";

export async function fetchSearchResult(
  e: React.FormEvent | null,
  searchReq: string,
  setSearchResponse: React.Dispatch<React.SetStateAction<{ [index: string]: any }>>
) {
  e?.preventDefault();
  const data = await fetchSearchData(searchReq);
  if (data != null) {
    setSearchResponse(data);
  }
}

/** Fetch search JSON or null on error (alert already shown). */
export async function fetchSearchData(
  searchReq: string,
): Promise<{ [index: string]: any } | null> {
  const response = await cachedSearch(searchReq).catch(
    (err: { response?: { status: number; data: any } }) => err?.response,
  );

  if (response && response.status === 200) {
    guardSearchPayload(response.data);
    return response.data;
  }
  alert("Error: " + response?.status + " - " + response?.data?.error);
  return null;
}

export function filterResponse(searchResponse: { [index: string]: any }) {
  if (isEmpty(searchResponse)) {
    return searchResponse;
  }

  try {
    const resultResponse: { [index: string]: any } = { ...searchResponse };
    resultResponse["metadata"] = [];
    searchResponse["metadata"]?.forEach((meta_item: RuntimeMetadataColumn) => {
      if (!meta_item.hidden || meta_item.entity_count_key || meta_item.primary_key) {
        resultResponse["metadata"].push(meta_item);
      }
    });

    resultResponse["data"] = [];

    const meta_defaults: { [ind: string]: any } = {};
    searchResponse["metadata"]?.forEach((meta_item: RuntimeMetadataColumn) => {
      const classification = meta_item.classification;
      if (!classification || meta_item.hidden) return;
      const curr_num = classification.level;
      if (!(curr_num in meta_defaults)) {
        meta_defaults[curr_num] = { default: "", custom: [] };
      }
      const curr_tag = classification.tag ?? "default";
      if (curr_tag === "default" || curr_tag === "original") {
        meta_defaults[curr_num]["default"] = meta_item["column"];
      } else {
        meta_defaults[curr_num]["custom"].push(meta_item["column"]);
      }
    });

    searchResponse["metadata"]?.forEach((meta_item: RuntimeMetadataColumn) => {
      const default_col = meta_item.default_column;
      if (!default_col || meta_item.hidden) return;
      if (!(default_col in meta_defaults)) {
        meta_defaults[default_col] = { default: default_col, custom: [] };
      }
      meta_defaults[default_col]["custom"].push(meta_item.column);
    });

    searchResponse["data"]?.forEach((sourceRow: { [index: string]: string }) => {
      const row = { ...sourceRow };
      Object.values(meta_defaults).forEach((obj: { default: string; custom: string[] }) => {
        const default_col = obj["default"];
        obj["custom"].forEach((col: string) => {
          const value = row[col] ?? "";
          if (value.replaceAll(" ", "") === "" || value.replaceAll(" ", "") === "NoValue") {
            row[col] = row[default_col];
          }
        });
      });
      resultResponse["data"].push(row);
    });

    return resultResponse;
  } catch {
    reportSchemaSuspicion({
      message:
        "Could not apply search metadata to the result rows — the format may no longer match.",
      detail: "Try clearing the API cache, then reload this page.",
    });
    return searchResponse;
  }
}
