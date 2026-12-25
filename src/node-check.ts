/**
 * Called before the rest of the app is loaded. A native module built for another
 * Node version can abort the process with no message at all, so check first.
 */
export function requireNode(major = 22) {
  if (Number(process.versions.node.split('.')[0]) >= major) return;
  console.error(`This needs Node ${major} or newer, but this is Node ${process.versions.node}.`);
  console.error(`Install it:  curl -fsSL https://deb.nodesource.com/setup_${major}.x | bash - && apt install -y nodejs`);
  console.error('Then:        rm -rf node_modules && npm install');
  process.exit(1);
}
