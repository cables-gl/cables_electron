import PatchExportElectron from "./export_patch_electron.js";
import projectsUtil from "../utils/projects_util.js";

export default class HtmlExportElectron extends PatchExportElectron
{
    static getName()
    {
        return "html";
    }

    /**
     * @param {Project} project
     * @returns {Object}
     */
    getBuildOptions(project)
    {
        return {
            ...projectsUtil.getBuildOptions(project),
            "type": "html",
            "minify": false,
            "combinejs": false,
            "assets": "all"
        };
    }
}
