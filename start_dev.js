import { spawnSync } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
if (process.env.npm_config_apiconfig) args.push("--apiconfig=" + process.env.npm_config_apiconfig);

let result = null;
switch (process.platform)
{
case "win32":
    // .bat files can only be started through cmd
    result = spawnSync("cmd.exe", ["/c", path.join(dir, "cables.bat"), ...args], { "stdio": "inherit" });
    break;
case "darwin":
    result = spawnSync("bash", [path.join(dir, "cables.command"), ...args], { "stdio": "inherit" });
    break;
default:
    result = spawnSync("bash", [path.join(dir, "cables.sh"), ...args], { "stdio": "inherit" });
    break;
}
if (result.error)
{
    console.error("failed to run the start file", result.error);
    process.exit(1);
}
process.exit(result.status || 0);
