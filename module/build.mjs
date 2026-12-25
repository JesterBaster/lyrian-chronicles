/**
 * The version these files belong to, kept equal to system.json by a test.
 *
 * Foundry reads system.json on the server; the browser runs its own copy of the
 * code. After an update a browser can go on running the old files, and nothing
 * on the screen says so: the version shows as new while every fix is missing.
 */
export const BUILD_VERSION = "0.6.69";

/** Whether the browser is running other files than the server has. */
export function isStaleBuild(serverVersion, build = BUILD_VERSION) {
  const plain = (version) => String(version ?? "").trim().replace(/^v/i, "");
  return Boolean(plain(serverVersion)) && plain(serverVersion) !== plain(build);
}
