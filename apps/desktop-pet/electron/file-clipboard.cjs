// Keep the compare and clear in the main process, with no async IPC gap.
module.exports = function clearFileKey(clipboard, key) {
  if (typeof key !== "string" || !/^[\w-]{43}$/.test(key)) return false;
  try {
    if (clipboard.readText() !== key) return false;
    clipboard.clear();
    return true;
  } catch { return false; }
};
