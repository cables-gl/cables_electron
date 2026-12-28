import path from "path";
import sanitizeFileName from "sanitize-filename";
import { build } from "cables-shared-builder";
import helper from "../utils/helper_util.js";
import settings from "../electron/electron_settings.js";
import projectsUtil from "../utils/projects_util.js";
import PatchExportElectron from "./export_patch_electron.js";

export default class OgrafExportElectron extends PatchExportElectron
{
    static getName()
    {
        return "ograf";
    }

    /**
     * @param {String} patchName
     * @returns {String}
     */
    getOgrafExportDirName(patchName)
    {
        return sanitizeFileName(patchName).replace(/ /g, "_") + "_ograf";
    }

    /**
     * @param {Project} project
     * @returns {Object}
     */
    getBuildOptions(project)
    {
        return {
            ...projectsUtil.getBuildOptions(project),
            "type": "ograf",
            "clean": true
        };
    }

    /**
     * builds into <patchname>_ograf/ next to the patch file
     *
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
        try
        {
            project.exports = (project.exports || 0) + 1;
            projectsUtil.writeProjectToFile(projectFile, project);

            const exportDir = path.join(path.dirname(projectFile), this.getOgrafExportDirName(project.name));
            await build({
                "entry": projectFile,
                "output": { "path": exportDir },
                "options": this.getBuildOptions(project),
                "overrides": { "all": { "resolve": { "roots": [] }, "resolveLoader": { "roots": [] } } }
            }, this._log);

            const url = helper.pathToFileURL(exportDir);
            log.push({ "level": "info", "text": "saved to <a onclick=\"CABLES.CMD.ELECTRON.openFileManager('" + url + "');\">" + exportDir + "</a>" });
            return { "url": url, "log": log };
        }
        catch (e)
        {
            this._log.error("ograf export failed", e);
            e.msg = e.msg || e.message || String(e);
            e.log = log;
            throw e;
        }
    }
}
