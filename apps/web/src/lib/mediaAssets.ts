export function assetEndpointUrl(assetPath: string): string {
  return `/api/asset?${new URLSearchParams({ path: assetPath }).toString()}`;
}

export function mediaAssetCopyValue(
  action: "url" | "relative-path",
  input: { origin: string; path: string }
): string {
  return action === "url"
    ? new URL(assetEndpointUrl(input.path), input.origin).toString()
    : input.path;
}

export function formatAssetSize(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "Unknown size";
  if (size < 1024) return `${size} B`;
  const units = ["KB", "MB", "GB"] as const;
  let value = size / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}
