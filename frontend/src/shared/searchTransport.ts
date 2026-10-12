import type { AxiosRequestConfig, AxiosResponse } from "axios";
import { api } from "./api";

export function postSearch<T = unknown>(
  query: string,
  config: AxiosRequestConfig = {},
): Promise<AxiosResponse<T>> {
  return api.post<T>("/search", { q: query }, config);
}
