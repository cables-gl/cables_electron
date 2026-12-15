// eslint-disable-next-line import/no-extraneous-dependencies
import { app } from "electron";
import { utilProvider, Cables } from "cables-shared-api";
import path from "path";
import fs from "fs";
import mkdirp from "mkdirp";
import { fileURLToPath } from "url";
import settings from "./electron/electron_settings.js";
import buildHelper from "./utils/buildhelper_util.js";

class CablesElectron extends Cables
{
    constructor(provider, dirName, writableDirName, configLocation)
    {
        super(provider, dirName, writableDirName, configLocation);
        this._config.isPackaged = app.isPackaged;
        this._config.uiIndexHtml = path.join(this.getUiDistPath(), "index.html");
        if (writableDirName && !fs.existsSync(path.join(writableDirName, "/ops"))) mkdirp.sync(path.join(writableDirName, "/ops"));
    }

    isElectron()
    {
        return true;
    }

    getCommunityUrl()
    {
        return this._config.communityUrl;
    }

    getCommunitySandboxUrl()
    {
        return this._config.communitySandboxUrl;
    }

    isPackaged()
    {
        return this._config.isPackaged;
    }

    sendErrorReports()
    {
        return this._config.isPackaged || this._config.forceSendErrorReports;
    }

    inPackage(filePath)
    {
        if (!filePath) return false;
        if (!this.isPackaged()) return false;
        return filePath.startsWith(this._cables.getOpsPath());
    }

    getPackagedPath()
    {
        return this.getOpsPath();
    }

    getDistPath()
    {
        if (this._config.path.standaloneDist)
        {
            return path.join(this._dirname, this._config.path.standaloneDist);
        }
        return path.join(this.getApiPath(), "dist");
    }

    getAssetPath()
    {
        const currentProjectDir = settings.getCurrentProjectDir();
        let assetPath = "";
        if (!currentProjectDir)
        {
            assetPath = path.join(this._writeableDirName, "assets/");
        }
        else
        {
            assetPath = path.join(currentProjectDir);
        }
        if (!fs.existsSync(assetPath)) mkdirp.sync(assetPath);
        return assetPath;
    }

    getAssetLibraryPath()
    {
        if (!this._config.path.assets) return path.join(this.getPublicPath(), "assets/library/");
        return this._config.path.assets.startsWith("/") ? this._config.path.assets : path.join(this._dirname, this._config.path.assets, "library/");
    }

    getResourceAssetsPath()
    {
        return path.join(app.getAppPath(), "resources", "assets");
    }

    getExportAssetTargetPath()
    {
        return "";
    }

    getGenPath()
    {
        // keep seperate caches for packaged and local
        const genPath = path.join(this._writeableDirName, app.isPackaged ? "gen/" : "gen_dev/");
        if (!fs.existsSync(genPath)) mkdirp.sync(genPath);
        return genPath;
    }

    getOpHistoryFile()
    {
        return path.join(this._writeableDirName, "ophistory.json");
    }

    getOpDocsCachePath()
    {
        const cachePath = path.join(this.getGenPath(), "opdocs_collections/");
        if (!fs.existsSync(cachePath)) mkdirp.sync(cachePath);
        return cachePath;
    }

    getUserOpsPath()
    {
        if (!settings.getCurrentProjectDir()) return path.join(this.getOpsPath(), "/", this.USER_OPS_SUBDIR);
        return path.join(settings.getCurrentProjectDir(), "/ops/", this.USER_OPS_SUBDIR);
    }

    /**
     * team ops that are shipped with the packaged standalone, not the team ops of the current patch
     *
     * @returns {String}
     */
    getBundledTeamOpsPath()
    {
        return path.join(this.getOpsPath(), this.TEAM_OPS_SUBDIR);
    }

    getTeamOpsPath()
    {
        if (!settings.getCurrentProjectDir()) return path.join(this.getOpsPath(), "/", this.TEAM_OPS_SUBDIR);
        return path.join(settings.getCurrentProjectDir(), "/ops/", this.TEAM_OPS_SUBDIR);
    }

    getPatchOpsPath()
    {
        if (!settings.getCurrentProjectDir()) return path.join(this.getOpsPath(), "/", this.PATCH_OPS_SUBDIR);
        return path.join(settings.getCurrentProjectDir(), "/ops/", this.PATCH_OPS_SUBDIR);
    }

    getProjectOpsPath(create = false)
    {
        if (!settings.getCurrentProjectDir()) return null;
        const opsPath = path.join(settings.getCurrentProjectDir(), "/ops/");
        if (create && !fs.existsSync(opsPath)) mkdirp.sync(opsPath);
        return opsPath;
    }

    _createDirectories()
    {
        if (!fs.existsSync(this.getGenPath())) mkdirp.sync(this.getGenPath());
        if (!fs.existsSync(this.getOpDocsCachePath())) mkdirp.sync(this.getOpDocsCachePath());
        if (!fs.existsSync(this.getOpDocsFile())) fs.writeFileSync(this.getOpDocsFile(), JSON.stringify({ "generated": Date.now(), "opDocs": [] }));
        if (!fs.existsSync(this.getOpLookupFile())) fs.writeFileSync(this.getOpLookupFile(), JSON.stringify({ "names": {}, "ids": {} }));
    }
}

const metaUrl = new URL(".", import.meta.url);
const __dirname = fileURLToPath(metaUrl.href);
let configLocation = null;
if (app.isPackaged)
{
    configLocation = path.resolve(__dirname, "..", "cables.json");
}
else
{
    const customConfig = app.commandLine.getSwitchValue("apiconfig") || process.env.npm_config_apiconfig;
    const appPath = path.resolve(__dirname, "..");
    const genPath = path.resolve(appPath, "../gen/electron/");
    const customConfigFile = path.join(appPath, "cables_env_" + customConfig + ".json");
    if (customConfig && !fs.existsSync(customConfigFile))
    {
        console.error("custom config set to", customConfig, "but", customConfigFile, "does not exist");
        process.exit(1);
    }
    buildHelper.rebuildCablesJson(appPath, customConfig, genPath);
    configLocation = path.join(genPath, customConfig ? "cables_env_" + customConfig + ".json" : "cables.json");
}
export default new CablesElectron(utilProvider, __dirname, app.getPath("userData"), configLocation);
