import { net } from "electron";
import { promisify } from "util";
import { SharedHelperUtil, utilProvider } from "cables-shared-api";
import path from "path";
import fs from "fs";
import { fileURLToPath, pathToFileURL } from "url";
import cables from "../cables.js";
import settings from "../electron/electron_settings.js";
import opsUtil from "./ops_util.js";

class HelperUtil extends SharedHelperUtil
{
    constructor(provider)
    {
        super(provider);
    }

    fileURLToPath(url, convertRelativeToProject = false)
    {
        if (!url || url === "0") return "";
        if (url.includes("://") && !url.startsWith("file://"))
        {
            return "";
        }

        let fileUrl = decodeURI(url);
        let filePath = fileUrl;

        const uiDistPath = cables.getUiDistPath();
        filePath = filePath.replace("file://" + uiDistPath, "");
        if (convertRelativeToProject && !filePath.startsWith("file:") && !path.isAbsolute(filePath))
        {
            filePath = path.join(cables.getAssetPath(), filePath);
            try
            {
                fileUrl = pathToFileURL(filePath);
            }
            catch (e)
            {
                this._log.error("failed to convert to project path", url, filePath, e);
                return "";
            }
        }
        try
        {
            return fileURLToPath(fileUrl);
        }
        catch (e)
        {
            this._log.info("failed to create path from url", convertRelativeToProject, fileUrl, url, e);
            return "";
        }
    }

    pathToFileURL(thePath, convertRelativeToProject = false)
    {
        if (thePath && thePath.startsWith("file:")) return thePath;
        if (convertRelativeToProject && !path.isAbsolute(thePath))
        {
            return pathToFileURL(path.join(cables.getAssetPath(), thePath)).href;
        }
        else
        {
            return thePath ? pathToFileURL(thePath).href : null;
        }
    }

    isLocalAssetPath(thePath)
    {
        const currentProjectDir = settings.getCurrentProjectDir();
        return (currentProjectDir && thePath.startsWith(currentProjectDir));
    }

    /**
     * @param {String} opIdentifier
     * @param {{name: String, dir?: String}} [historyEntry]
     */
    async getOpNotFoundErrorVars(opIdentifier, historyEntry = null)
    {
        let text = "Could not find op with id " + opIdentifier;
        if (historyEntry && historyEntry.name) text = "Could not find op " + historyEntry.name + " (id " + opIdentifier + ")";
        const errorVars = {
            "name": historyEntry?.name,
            "text": text,
            "hideEnvButton": true
        };
        return errorVars;
    }

    /**
     * @param {String} baseDir
     * @param {String} [fileName]
     * @param {String} [dir]
     * @returns {Object}
     */
    getFilesRecursive(baseDir, fileName = null, dir = null)
    {
        if (!dir) dir = baseDir;
        let results = {};
        const list = fs.readdirSync(dir);
        list.forEach((file) =>
        {
            file = dir + "/" + file;
            const stat = fs.statSync(file);
            if (stat && stat.isDirectory())
            {
                if (path.basename(file) === "node_modules") return;
                results = { ...results, ...this.getFilesRecursive(baseDir, fileName, file) };
            }
            else
            {
                const fileBaseName = file.replace(baseDir, "");
                if (!fileName || fileBaseName.endsWith(fileName)) results[fileBaseName] = fs.readFileSync(file);
            }
        });
        return results;
    }

    /**
     * @param {String} baseDir
     * @param {String} [fileName]
     * @param {String} [dir]
     * @returns {String[]}
     */
    getFileNamesRecursive(baseDir, fileName = null, dir = null)
    {
        if (!dir) dir = baseDir;
        let results = [];
        if (!fs.existsSync(dir)) return results;
        const list = fs.readdirSync(dir);
        list.forEach((file) =>
        {
            file = dir + "/" + file;
            const stat = fs.statSync(file);
            if (stat && stat.isDirectory())
            {
                if (path.basename(file) === "node_modules") return;
                results = [...results, ...this.getFileNamesRecursive(baseDir, fileName, file)];
            }
            else
            {
                const fileBaseName = file.replace(baseDir, "");
                if (!fileName || fileBaseName.endsWith(fileName)) results.push(fileBaseName);
            }
        });
        return results;
    }
}
export default new HelperUtil(utilProvider);
