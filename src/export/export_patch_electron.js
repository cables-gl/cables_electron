import fs from "fs";
import path from "path";
import { pipeline } from "stream/promises";
import archiver from "archiver";
import { app } from "electron";
import { build } from "cables-shared-builder";
import cables from "../cables.js";
import logger from "../utils/logger.js";
import helper from "../utils/helper_util.js";
import settings from "../electron/electron_settings.js";
import electronApp from "../electron/main.js";
import projectsUtil from "../utils/projects_util.js";

export default class PatchExportElectron
{

    /**
     * @param {Object} [options]
     * @param {Boolean} [options.buildable=false]
     */
    constructor(options = {})
    {
        this._log = logger;
        this.options = options;
    }

    static getName()
    {
        return "patch";
    }

    static getExportOptions(user, teams, project, exportQuota)
    {
        return {
            "type": this.getName(),
            "allowed": true,
            "possible": true,
            "fields": {}
        };
    }

    /**
     * @param {Project} project
     * @returns {Object}
     */
    getBuildOptions(project)
    {
        return {
            ...projectsUtil.getBuildOptions(project),
            "type": "patch",
            "assets": "all",
            "buildable": !!this.options.buildable,
            "providedOpsDirs": [cables.getCoreOpsPath(), cables.getExtensionOpsPath()]
        };
    }

    /**
     * @param {Project} project
     * @returns {Promise<{url: String, log: Object[]}>} throws an error with msg and log
     */
    async doExport(project)
    {
        const projectFile = settings.getCurrentProjectFile();
        if (!project || !projectFile)
        {
            const error = new Error("save the patch first");
            error.msg = error.message;
            throw error;
        }

        const log = [];

        let buildDir = null;
        try
        {
            project.exports = (project.exports || 0) + 1;
            projectsUtil.writeProjectToFile(projectFile, project);

            let exportType = this.constructor.getName();
            if (this.options.buildable) exportType += "_buildable";
            const zipFileName = projectsUtil.getExportFileName(project, exportType);
            const exportDir = projectsUtil.getExportTargetPath(project);
            let zipFile = path.join(exportDir, zipFileName);
            if (!fs.existsSync(exportDir))
            {
                zipFile = await electronApp.exportProjectFileDialog(zipFileName);
                if (!zipFile)
                {
                    const error = new Error("CANCELLED");
                    error.msg = error.message;
                    throw error;
                }
            }

            buildDir = fs.mkdtempSync(path.join(app.getPath("temp"), "cables_export_"));
            // TODO remove: temporary log to find where resolved paths lose their leading slash on linux
            const log = this._log;
            log.warn("resolve debug: cwd", process.cwd(), "resourcesPath", process.resourcesPath, "entry", projectFile, "options", JSON.stringify(this.getBuildOptions(project)));
            let badPaths = 0;
            const resolveDebug = {
                "apply": (resolver) =>
                {
                    ["resolve", "parsedResolve", "describedResolve", "relative", "describedRelative", "rawFile", "file", "existingFile", "resolved"].forEach((hookName) =>
                    {
                        resolver.getHook(hookName).tapAsync("cablesResolveDebug", (request, resolveContext, callback) =>
                        {
                            const p = String(request.path);
                            if ((!path.isAbsolute(p) || (p.includes(".asar") && !p.startsWith(process.resourcesPath))) && badPaths < 20)
                            {
                                badPaths++;
                                log.warn("resolve debug:", hookName, "path", p, "request", request.request, "context", JSON.stringify(request.context), "stack", (resolveContext.stack ? [...resolveContext.stack].slice(-5).join(" | ") : ""));
                            }
                            callback();
                        });
                    });
                }
            };
            await build({
                "entry": projectFile,
                "output": { "path": buildDir },
                "options": this.getBuildOptions(project),
                "overrides": { "all": { "resolve": { "symlinks": false, "plugins": [resolveDebug] }, "resolveLoader": { "symlinks": false, "plugins": [resolveDebug] } } }
            }, this._log);

            const zip = archiver("zip", { "zlib": { "level": 0 }, "forceLocalTime": true });
            zip.directory(buildDir, false);
            await Promise.all([pipeline(zip, fs.createWriteStream(zipFile)), zip.finalize()]);

            const url = helper.pathToFileURL(zipFile);
            log.push({ "level": "info", "text": "saved file to <a onclick=\"CABLES.CMD.ELECTRON.openFileManager('" + url + "');\">" + zipFile + "</a>" });
            return { "url": url, "log": log };
        }
        catch (e)
        {
            if (e.msg !== "CANCELLED") this._log.error(this.constructor.getName() + " export failed", e);
            e.msg = e.msg || e.message || String(e);
            e.log = log;
            throw e;
        }
        finally
        {
            if (buildDir) fs.rmSync(buildDir, { "recursive": true, "force": true });
        }
    }
}
