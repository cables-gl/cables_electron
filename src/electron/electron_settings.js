// eslint-disable-next-line import/no-extraneous-dependencies
import { app } from "electron";

import path from "path";
import fs from "fs";
import mkdirp from "mkdirp";
import jsonfile from "jsonfile";
import { sync as writeFileSync } from "write-file-atomic";
import helper from "../utils/helper_util.js";
import logger from "../utils/logger.js";
import projectsUtil from "../utils/projects_util.js";
import cables from "../cables.js";
import electronApp from "./main.js";

/**
 * @typedef ElectronOptions
 * @property {Object} [defaults]
 * @property {String} [configName]
 *
 */

/**
 * @typedef RecentProject
 * @property {String} _id
 * @property {String} shortId
 * @property {String} name
 * @property {String} [screenshot]
 * @property {String|null} created
 * @property {String|null} updated
 * @property {Number|null} fileMtime
 * @property {String} [thumbnail]
 */

class ElectronSettings
{

    #MAIN_CONFIG_NAME = "cables-electron-preferences";
    #PATCHID_FIELD = "patchId";
    #PROJECTFILE_FIELD = "patchFile";
    #CURRENTPROJECTDIR_FIELD = "currentPatchDir";
    #STORAGEDIR_FIELD = "storageDir";
    #USER_SETTINGS_FIELD = "userSettings";
    #RECENT_PROJECTS_FIELD = "recentProjects";
    #OPEN_DEV_TOOLS_FIELD = "openDevTools";
    #DOWNLOAD_PATH = "downloadPath";
    #LAST_PROJECT_DIR_FIELD = "lastPatchDir";
    #LAST_OP_DIR_PARENT_FIELD = "lastOpDirParent";
    #OP_DIRS_FIELD = "opDirectories";
    #WINDOW_BOUNDS = "windowBounds";
    #WINDOW_ZOOM_FACTOR = "windowZoomFactor";

    PROJECT_OP_DIR = "./ops";
    MAX_RECENT_PROJECTS = 30;

    /** @type ElectronOptions */
    #opts = { "defaults": {} };

    #data = {};
    #temporaryData = {};
    #settingsFile = {};

    #log = logger;

    constructor(storageDir)
    {

        this.SESSION_PARTITION = "persist:cables:standalone";

        if (storageDir && !fs.existsSync(storageDir))
        {
            mkdirp.sync(storageDir);
        }

        this.#opts.configName = this.#MAIN_CONFIG_NAME;

        this.#opts.defaults[this.#USER_SETTINGS_FIELD] = {};
        this.#opts.defaults[this.#PATCHID_FIELD] = null;
        this.#opts.defaults[this.#PROJECTFILE_FIELD] = null;
        this.#opts.defaults[this.#CURRENTPROJECTDIR_FIELD] = null;
        this.#opts.defaults[this.#STORAGEDIR_FIELD] = storageDir;
        this.#opts.defaults[this.#RECENT_PROJECTS_FIELD] = {};
        this.#opts.defaults[this.#OP_DIRS_FIELD] = [];
        this.#opts.defaults[this.#LAST_PROJECT_DIR_FIELD] = null;
        this.#opts.defaults[this.#LAST_OP_DIR_PARENT_FIELD] = null;

        this.#opts.defaults[this.#OPEN_DEV_TOOLS_FIELD] = false;
        this.#opts.defaults[this.#DOWNLOAD_PATH] = app.getPath("downloads");

        this.#data = this.#opts.defaults;
        this.#settingsFile = path.join(this.#data[this.#STORAGEDIR_FIELD], this.#opts.configName + ".json");

        this.refresh();
        this.set("currentUser", this.getCurrentUser(), true);
    }

    refresh()
    {
        if (this.#data && this.#data.hasOwnProperty(this.#STORAGEDIR_FIELD) && this.#data[this.#STORAGEDIR_FIELD])
        {
            const storedData = this._parseDataFile(this.#settingsFile, { ...this.#opts.defaults });
            Object.keys(this.#opts.defaults).forEach((key) =>
            {
                if (!storedData.hasOwnProperty(key)) storedData[key] = this.#opts.defaults[key];
            });
            // temporary values are not in the file, keep them in memory
            Object.assign(storedData, this.#temporaryData);
            this.#data = storedData;
            this.#data.paths = {
                "home": app.getPath("home"),
                "appData": app.getPath("appData"),
                "userData": app.getPath("userData"),
                "sessionData": app.getPath("sessionData"),
                "temp": app.getPath("temp"),
                "exe": app.getPath("exe"),
                "module": app.getPath("module"),
                "desktop": app.getPath("desktop"),
                "documents": app.getPath("documents"),
                "downloads": app.getPath("downloads"),
                "music": app.getPath("music"),
                "pictures": app.getPath("pictures"),
                "videos": app.getPath("videos"),
                "logs": app.getPath("logs"),
                "crashDumps": app.getPath("crashDumps")
            };
            const dir = this.get(this.#CURRENTPROJECTDIR_FIELD);
            const id = this.get(this.#PATCHID_FIELD);
            if (dir && id)
            {
                this.#data.paths.assetPath = path.join(dir, "assets", id, "/");
                this.#data.paths.patchPath = path.join(dir, "/");
            }
            else if (id)
            {
                this.#data.paths.assetPath = path.join(".", "assets", id, "/");
            }
            if (process.platform === "win32")
            {
                this.#data.paths.recent = app.getPath("recent");
            }
        }
    }

    getAll()
    {
        return this.#data;
    }

    /**
     *
     * @param {String} key
     * @param {*} defaultValue
     * @returns {any}
     */
    get(key, defaultValue = null)
    {
        if (!this.#data)
        {
            return defaultValue;
        }
        return this.#data.hasOwnProperty(key) ? this.#data[key] : defaultValue;
    }

    /**
     *
     * @param {String} key
     * @param {any} val
     * @param {Boolean} [temporary=false]
     */
    set(key, val, temporary = false)
    {
        this.#data[key] = val;
        if (temporary)
        {
            // only this session, never written to the file
            this.#temporaryData[key] = val;
            return;
        }
        delete this.#temporaryData[key];

        let storedData = this._parseDataFile(this.#settingsFile, null);
        if (!storedData || typeof storedData !== "object") storedData = this.#getPersistentData();
        storedData[key] = val;
        delete storedData.paths;

        writeFileSync(this.#settingsFile, JSON.stringify(storedData));
        this.refresh();
    }

    /**
     * settings from memory without temporary values and computed paths
     *
     * @returns {Object}
     */
    #getPersistentData()
    {
        const data = { ...this.#data };
        Object.keys(this.#temporaryData).forEach((key) =>
        {
            delete data[key];
        });
        delete data.paths;
        return data;
    }

    /**
     *
     * @returns {String|null}
     */
    getCurrentProjectDir()
    {
        let value = this.get(this.#CURRENTPROJECTDIR_FIELD);
        if (value && !value.endsWith("/")) value = path.join(value, "/");
        return value;
    }

    getCurrentProject()
    {
        return this._currentProject;
    }

    setProject(projectFile, newProject)
    {
        let projectDir = null;
        if (projectFile) projectDir = path.dirname(projectFile);
        this._setCurrentProjectFile(projectFile);
        this._setCurrentProjectDir(projectDir);
        this._setCurrentProject(projectFile, newProject);
        if (projectDir) this.set(this.#LAST_PROJECT_DIR_FIELD, projectDir);
    }

    /**
     * @returns {String|null}
     */
    getLastProjectDir()
    {
        const dir = this.get(this.#LAST_PROJECT_DIR_FIELD);
        if (dir && fs.existsSync(dir)) return dir;
        return null;
    }

    /**
     *
     * @returns {String|null}
     */
    getLastOpDirParent()
    {
        const dir = this.get(this.#LAST_OP_DIR_PARENT_FIELD);
        if (dir && fs.existsSync(dir)) return dir;
        return null;
    }

    /**
     * @param {String} dir
     */
    setLastOpDirParent(dir)
    {
        this.set(this.#LAST_OP_DIR_PARENT_FIELD, dir);
    }

    /**
     *
     * @returns {User}
     */
    getCurrentUser()
    {
        let username = this.getUserSetting("authorName", "") || "";
        return {
            "username": username,
            "_id": helper.generateRandomId(),
            "profile_theme": "dark",
            "isStaff": false,
            "usernameLowercase": username.toLowerCase(),
            "isAdmin": false,
            "created": new Date()
        };
    }

    setUserSettings(value)
    {
        this.set(this.#USER_SETTINGS_FIELD, value);
    }

    getUserSetting(key, defaultValue = null)
    {
        const userSettings = this.get(this.#USER_SETTINGS_FIELD);
        if (!userSettings) return defaultValue;
        if (!userSettings.hasOwnProperty(key)) return defaultValue;
        return userSettings[key];
    }

    /**
     *
     * @returns {Object}
     */
    getUserSettings()
    {
        return this.get(this.#USER_SETTINGS_FIELD, {});
    }

    getCurrentProjectFile()
    {
        const projectFile = this.get(this.#PROJECTFILE_FIELD);
        if (projectFile && projectFile.endsWith(projectsUtil.CABLES_PROJECT_FILE_EXTENSION)) return projectFile;
        return null;
    }

    getBuildInfo()
    {
        const coreFile = path.join(cables.getUiDistPath(), "js", "buildinfo.json");
        const uiFile = path.join(cables.getUiDistPath(), "buildinfo.json");
        const electronFile = path.join(cables.getDistPath(), "public", "js", "buildinfo.json");
        let core = {};
        if (fs.existsSync(coreFile))
        {
            try
            {
                core = jsonfile.readFileSync(coreFile);
            }
            catch (e)
            {
                this.#log.info("failed to parse buildinfo from", coreFile);
            }
        }

        let ui = {};
        if (fs.existsSync(uiFile))
        {
            try
            {
                ui = jsonfile.readFileSync(uiFile);
            }
            catch (e)
            {
                this.#log.info("failed to parse buildinfo from", uiFile);
            }
        }

        let api = {};
        if (fs.existsSync(electronFile))
        {
            try
            {
                api = jsonfile.readFileSync(electronFile);
            }
            catch (e)
            {
                this.#log.info("failed to parse buildinfo from", electronFile);
            }
        }

        return {
            "updateWarning": false,
            "core": core,
            "ui": ui,
            "api": api
        };
    }

    // helper methods
    _parseDataFile(filePath, defaults)
    {
        try
        {
            let jsonContent = fs.readFileSync(filePath);
            return JSON.parse(jsonContent);
        }
        catch (error)
        {
            this.#log.info("failed to find/parse usersettings, setting defaults", error);
            return defaults;
        }
    }

    /**
     *
     * @returns {RecentProject[]}
     */
    getRecentProjects()
    {
        const recents = this.get(this.#RECENT_PROJECTS_FIELD) || {};
        const files = Object.keys(recents);
        const newRecents = {};
        const recentProjects = [];
        let numRecents = 0;
        let changed = false;
        for (let i = 0; i < files.length; i++)
        {
            if (numRecents >= this.MAX_RECENT_PROJECTS) break;

            const file = files[i];
            const fileMtime = this._getFileMtime(file);
            let recent = recents[file];
            if (fileMtime && (!recent || recent.fileMtime !== fileMtime))
            {
                try
                {
                    recent = this._toRecentProjectInfo(jsonfile.readFileSync(file), fileMtime);
                    changed = true;
                }
                catch (e)
                {
                    this.#log.info("failed to parse project file for recent projects, ignoring", file);
                    continue;
                }
            }
            if (!recent) continue;
            newRecents[file] = recent;
            numRecents++;
            // keep missing files stored, they might be on a disconnected drive
            if (fileMtime) recentProjects.push(recent);
        }
        if (changed || numRecents !== files.length) this.setRecentProjects(newRecents);
        return recentProjects;
    }

    getRecentProjectFile(projectId)
    {
        const recentProjects = this.get(this.#RECENT_PROJECTS_FIELD) || {};
        for (const file in recentProjects)
        {
            const recent = recentProjects[file];
            if (recent && (recent._id === projectId || recent.shortId === projectId))
            {
                if (fs.existsSync(file)) return file;
            }
        }
        return null;
    }

    setRecentProjects(recents)
    {
        const newest = Object.entries(recents || {}).slice(0, this.MAX_RECENT_PROJECTS);
        return this.set(this.#RECENT_PROJECTS_FIELD, Object.fromEntries(newest));
    }

    replaceInRecentProjects(oldFile, newFile, newProject)
    {
        const recents = this.get(this.#RECENT_PROJECTS_FIELD) || {};
        delete recents[oldFile];
        this._updateRecentProjects(newFile, newProject);
        return this.getRecentProjects();
    }

    /**
     * @param {String} projectFile
     * @param {Project} project
     */
    _updateRecentProjects(projectFile, project)
    {
        const recents = this.get(this.#RECENT_PROJECTS_FIELD) || {};
        delete recents[projectFile];
        const newRecents = {};
        newRecents[projectFile] = this._toRecentProjectInfo(project, this._getFileMtime(projectFile));
        this.setRecentProjects(Object.assign(newRecents, recents));
    }

    /**
     * @param {String} file
     * @returns {Number|null}
     */
    _getFileMtime(file)
    {
        try
        {
            return fs.statSync(file).mtimeMs;
        }
        catch (e)
        {
            return null;
        }
    }

    _setCurrentProjectFile(value)
    {
        this.set(this.#PROJECTFILE_FIELD, value);
    }

    /**
     * @param {Project & {screenshot?: String}} project
     * @param {Number|null} [fileMtime]
     * @returns {RecentProject|null}
     */
    _toRecentProjectInfo(project, fileMtime = null)
    {
        if (!project) return null;
        return {
            "_id": project._id,
            "shortId": project.shortId,
            "name": project.name,
            "screenshot": project.screenshot,
            "created": new Date(project.created).toJSON(),
            "updated": new Date(project.updated).toJSON(),
            "fileMtime": fileMtime
        };
    }

    _setCurrentProjectDir(value)
    {
        if (value) value = path.join(value, "/");
        this.set(this.#CURRENTPROJECTDIR_FIELD, value);
    }

    _setCurrentProject(projectFile, project)
    {
        this._currentProject = project;
        projectsUtil.invalidateProjectCaches();
        if (project)
        {
            this.set(this.#PATCHID_FIELD, project._id);
        }
        if (projectFile && project)
        {
            const projectName = path.basename(projectFile, "." + projectsUtil.CABLES_PROJECT_FILE_EXTENSION);
            if (project.name !== projectName)
            {
                project.name = projectName;
                project.summary = project.summary || {};
                project.summary.title = project.name;
                projectsUtil.writeProjectToFile(projectFile, project);
            }
            this.addToRecentProjects(projectFile, project);
        }
        electronApp.updateTitle();
    }

    addToRecentProjects(projectFile, project)
    {
        if (!projectFile || !project) return;
        app.addRecentDocument(projectFile);
        this._updateRecentProjects(projectFile, project);
    }

    getProjectFromFile(projectFile)
    {
        if (!projectFile || !fs.existsSync(projectFile)) return null;
        const project = fs.readFileSync(projectFile);
        try
        {
            return JSON.parse(project.toString("utf-8"));
        }
        catch (e)
        {
            this.#log.error("failed to parse project from projectfile", projectFile, e);
        }
        return null;
    }

    getDownloadPath()
    {
        const customDownloadPath = this.get(this.#DOWNLOAD_PATH);
        return customDownloadPath || app.getPath("downloads");
    }

    /**
     *
     * @returns {Boolean}
     */
    getOpenDevTools()
    {
        return !!this.get(this.#OPEN_DEV_TOOLS_FIELD, false);
    }

    /**
     *
     * @param {Boolean} value
     */
    setOpenDevTools(value)
    {
        this.set(this.#OPEN_DEV_TOOLS_FIELD, !!value);
    }

    /**
     *
     * @returns {Object<String, Object>}
     */
    getWindowBounds()
    {
        return this.get(this.#WINDOW_BOUNDS, {});
    }

    /**
     *
     * @param {Object<String, Object>} value
     */
    setWindowBounds(value)
    {
        this.set(this.#WINDOW_BOUNDS, value);
    }

    /**
     *
     * @returns {Number}
     */
    getWindowZoomFactor()
    {
        return this.get(this.#WINDOW_ZOOM_FACTOR, 1.0);
    }

    /**
     *
     * @param {Number} value
     */
    setWindowZoomFactor(value)
    {
        this.set(this.#WINDOW_ZOOM_FACTOR, value);
    }

    /**
     *
     * @returns {String[]}
     */
    getOpDirs()
    {
        return this.get(this.#OP_DIRS_FIELD, []).filter((dir) =>
        {
            if (dir === this.PROJECT_OP_DIR) return true;
            return path.isAbsolute(dir) && !this.isFixedOpDir(dir);
        });
    }

    /**
     *
     * @param {String} opDir
     * @param {Boolean} [atTop=false]
     * @returns {String[]}
     */
    addOpDir(opDir, atTop = false)
    {
        if (!opDir || !path.isAbsolute(opDir)) return this.getOpDirs();
        let dirs = this.get(this.#OP_DIRS_FIELD, []);
        if (atTop)
        {
            dirs.unshift(opDir);
        }
        else
        {
            dirs.push(opDir);
        }
        dirs = helper.uniqueArray(dirs);
        this.set(this.#OP_DIRS_FIELD, dirs);
        projectsUtil.invalidateProjectCaches();
        return dirs;
    }

    /**
     *
     * @param {String} opDir
     * @returns {String[]}
     */
    removeOpDir(opDir)
    {
        let dirs = this.get(this.#OP_DIRS_FIELD, []);
        dirs = dirs.filter((dirName) =>
        {
            return dirName !== opDir;
        });
        dirs = helper.uniqueArray(dirs);
        this.set(this.#OP_DIRS_FIELD, dirs);
        projectsUtil.invalidateProjectCaches();
        return dirs;
    }

    /**
     * removes all user op dirs, keeps the patch op dir
     *
     * @returns {String[]}
     */
    removeUserOpDirs()
    {
        const dirs = this.get(this.#OP_DIRS_FIELD, []).filter((dirName) =>
        {
            return this.isFixedOpDir(dirName);
        });
        this.set(this.#OP_DIRS_FIELD, dirs);
        projectsUtil.invalidateProjectCaches();
        return dirs;
    }

    /**
     *
     * @param {String[]} orderedOpDirs
     * @returns {String[]}
     */
    reorderOpDirs(orderedOpDirs)
    {
        let dirs = [];
        const projectDir = this.getCurrentProjectDir();
        orderedOpDirs.forEach((opDir) =>
        {
            if (projectDir && opDir === path.join(projectDir, "ops")) dirs.push(this.PROJECT_OP_DIR);
            else if (path.isAbsolute(opDir) && !this.isFixedOpDir(opDir)) dirs.push(opDir);
        });

        const storedDirs = this.getOpDirs();
        storedDirs.forEach((dir) =>
        {
            if (!dirs.includes(dir)) dirs.push(dir);
        });
        dirs = helper.uniqueArray(dirs);
        this.set(this.#OP_DIRS_FIELD, dirs);
        projectsUtil.invalidateProjectCaches();
        return dirs;
    }

    /**
     *
     * @param {String} dir
     * @returns {Boolean}
     */
    isFixedOpDir(dir)
    {
        const projectDir = this.getCurrentProjectDir();
        if (projectDir)
        {
            const projectOpDir = path.join(projectDir, "ops");
            if (dir === projectOpDir) return true;
            if (path.dirname(dir) === path.resolve(projectOpDir, cables.TEAM_OPS_SUBDIR)) return true;
            if (path.dirname(dir) === path.resolve(projectOpDir, cables.EXTENSION_OPS_SUBDIR)) return true;
        }
        if (dir === this.PROJECT_OP_DIR) return true;
        if (cables.isPackaged() && path.dirname(dir) === path.resolve(cables.getBundledTeamOpsPath())) return true;
        if (cables.isPackaged()) return false;
        if (path.dirname(dir) === path.resolve(cables.getExtensionOpsPath())) return true;
        return dir === cables.getCoreOpsPath();
    }
}
export default new ElectronSettings(path.join(app.getPath("userData")));
