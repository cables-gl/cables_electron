import { SharedProjectsUtil, utilProvider } from "cables-shared-api";
import path from "path";
import sanitizeFileName from "sanitize-filename";
import { app } from "electron";
import pako from "pako";
import crypto from "crypto";
import jsonfile from "jsonfile";
import fs from "fs";
import settings from "../electron/electron_settings.js";
import helper from "./helper_util.js";
import cables from "../cables.js";
import filesUtil from "./files_util.js";
import opsUtil from "./ops_util.js";
import storageUtil from "./storage_util.js";

class ProjectsUtil extends SharedProjectsUtil
{
    constructor(provider)
    {
        super(provider);
        this.CABLES_PROJECT_FILE_EXTENSION = "cables";

        this.CACHE_CHECK_INTERVAL = 2000;
        this.TARGET_ERROR_SAVE_PATCH = "SAVE_PATCH";
        this.TARGET_ERROR_NO_OP_DIR = "NO_OP_DIR";

        this._dirInfos = null;
        this._projectOpDocs = null;
        this._projectCachesSignature = null;
        this._lastProjectCacheCheck = 0;
    }

    getAssetPath(projectId)
    {
        return cables.getAssetPath();
    }

    getAssetPathUrl(projectId)
    {
        return "./assets/";
    }

    getScreenShotPath(pId)
    {
        return path.join(app.getPath("userData"), "screenshots/");
    }

    getScreenShotFileName(proj, ext)
    {
        const screenShotPath = this.getScreenShotPath(proj.id);
        return path.join(screenShotPath, "/", filesUtil.realSanitizeFilename(proj.name) + "." + ext);
    }

    /**
     *
     * @param {User} [owner]
     * @returns {Project}
     */
    generateNewProject(owner)
    {
        if (!owner) owner = settings.getCurrentUser();
        const now = new Date();
        const projectId = helper.generateRandomId();
        const shortId = helper.generateShortId(projectId, now.getTime());
        const randomize = settings.getUserSetting("randomizePatchName", false);
        const newProjectName = this.getNewProjectName(randomize);

        return {
            "_id": projectId,
            "shortId": shortId,
            "name": newProjectName,
            "description": "",
            "userId": owner._id,
            "cachedUsername": owner.username,
            "created": now,
            "updated": now,
            "visibility": "private",
            "ops": [],
            "settings": {
                "licence": "none"
            },
            "userList": [owner],
            "teams": [],
            "log": []
        };
    }

    getNewProjectName(randomize = false)
    {
        return "untitled";
    }

    getProjectOpDirs(project, reverse = false, addLocalCoreIfPackaged = true)
    {
        let opsDirs = [];

        const projectDir = settings.getCurrentProjectDir();

        const projectOpDir = projectDir ? path.join(projectDir, "ops") : null;
        const settingsDirs = settings.getOpDirs();
        settingsDirs.forEach((dir) =>
        {
            if (dir === settings.PROJECT_OP_DIR)
            {
                if (projectOpDir) opsDirs.push(projectOpDir);
            }
            else
            {
                opsDirs.push(dir);
            }
        });
        if (projectOpDir && !opsDirs.includes(projectOpDir)) opsDirs.push(projectOpDir);
        if (projectOpDir)
        {
            // exported patches have their team and extension ops in namespace dirs, these are op dirs of their own
            let patchNamespaceDirs = this.getNamespaceOpDirs(path.resolve(projectOpDir, cables.TEAM_OPS_SUBDIR));
            patchNamespaceDirs = patchNamespaceDirs.concat(this.getNamespaceOpDirs(path.resolve(projectOpDir, cables.EXTENSION_OPS_SUBDIR)));
            opsDirs.splice(opsDirs.indexOf(projectOpDir) + 1, 0, ...patchNamespaceDirs);
        }
        if (cables.isPackaged()) opsDirs = opsDirs.concat(this.getNamespaceOpDirs(cables.getBundledTeamOpsPath()));

        if (addLocalCoreIfPackaged && !cables.isPackaged())
        {
            opsDirs = opsDirs.concat(this.getNamespaceOpDirs(cables.getExtensionOpsPath()));
            opsDirs.push(cables.getCoreOpsPath());
        }
        opsDirs = helper.uniqueArray(opsDirs);
        if (reverse) return opsDirs.reverse();
        return opsDirs;
    }

    /**
     *
     * @param {String} parentDir
     * @returns {String[]}
     */
    getNamespaceOpDirs(parentDir)
    {
        let entries = [];
        try
        {
            entries = fs.readdirSync(parentDir, { "withFileTypes": true });
        }
        catch (e) {}
        const dirs = [];
        entries.forEach((entry) =>
        {
            if (entry.isDirectory() && entry.name.startsWith(opsUtil.PREFIX_OPS)) dirs.push(path.join(parentDir, entry.name));
        });
        return dirs.sort();
    }

    getProjectFileName(project)
    {
        return sanitizeFileName(project.name).replace(/ /g, "_") + "." + this.CABLES_PROJECT_FILE_EXTENSION;
    }

    writeProjectToFile(projectFile, project = null, patch = null)
    {
        if (!project) project = this.generateNewProject();
        if (!project.ops) project.ops = [];
        if (patch && (patch.data || patch.dataB64))
        {
            try
            {
                let buf = patch.data;
                if (patch.dataB64) buf = Buffer.from(patch.dataB64, "base64");

                const qData = JSON.parse(pako.inflate(buf, { "to": "string" }));
                if (qData.ops) project.ops = qData.ops;
                if (qData.ui) project.ui = qData.ui;
            }
            catch (e)
            {
                this._log.error("patch save error/invalid data", e);
                return;
            }
        }

        // filter imported ops, so we do not save these to the database
        project.ops = project.ops.filter((op) =>
        {
            return !(op.storage && op.storage.blueprint);
        });

        project.name = path.basename(projectFile, "." + this.CABLES_PROJECT_FILE_EXTENSION);
        project.summary = project.summary || {};
        project.summary.title = project.name;

        project.opsHash = crypto
            .createHash("sha1")
            .update(JSON.stringify(project.ops))
            .digest("hex");
        project.buildInfo = settings.getBuildInfo();
        storageUtil.writeJsonFileSync(projectFile, project);
        settings.addToRecentProjects(projectFile, project);
    }

    getUsedAssetFilenames(project, includeLibraryAssets = false)
    {
        const fileNames = [];
        if (!project || !project.ops) return [];
        const assetPorts = this.getProjectAssetPorts(project, includeLibraryAssets);
        let urls = assetPorts.map((assetPort) =>
        {
            let value = assetPort.value;
            if (value && value.startsWith("/assets/")) value = value.substring(1);
            return helper.pathToFileURL(value, true);
        });
        urls.forEach((url) =>
        {
            let fullPath = helper.fileURLToPath(url, true);
            if (fullPath && fs.existsSync(fullPath))
            {
                fileNames.push(fullPath);
            }
        });
        return helper.uniqueArray(fileNames);
    }

    getSummary(project)
    {
        if (!project) return {};
        return {
            "allowEdit": true,
            "title": project.name,
            "owner": settings.getCurrentUser(),
            "description": project.description,
            "licence": {
                "name": "No licence chosen"
            }
        };
    }

    /**
     *
     * @param {Project} currentProject
     * @param {Boolean} [includeOps=false]
     * @returns {import("cables-shared-client").OpDirInfo[]}
     */
    getOpDirs(currentProject, includeOps = false)
    {
        const dirs = this.getProjectOpDirs(currentProject);
        const dirInfos = [];

        // unsaved patches have no project dir
        const currentProjectDir = settings.getCurrentProjectDir();
        const projectDir = currentProjectDir ? path.join(currentProjectDir, "ops") : null;
        const extDir = path.resolve(cables.getExtensionOpsPath());
        const teamDir = path.resolve(cables.getBundledTeamOpsPath());
        const coreDir = cables.getCoreOpsPath();

        dirs.forEach((dir) =>
        {
            let type = "user";
            if (dir === projectDir) type = "patch";
            if (projectDir && path.dirname(dir) === path.resolve(projectDir, cables.TEAM_OPS_SUBDIR)) type = "exportnamespace";
            if (projectDir && path.dirname(dir) === path.resolve(projectDir, cables.EXTENSION_OPS_SUBDIR)) type = "exportnamespace";
            if (path.dirname(dir) === extDir) type = "dev";
            if (cables.isPackaged() && path.dirname(dir) === teamDir) type = "dev";
            if (dir === coreDir) type = "dev";

            const dirInfo = {
                "dir": dir,
                "removable": !settings.isFixedOpDir(dir),
                "type": type
            };
            const dirName = path.basename(dir);
            if (dirName.startsWith(opsUtil.PREFIX_OPS) && !fs.existsSync(path.join(dir, dirName + ".js"))) dirInfo.namespace = dirName;
            if (includeOps)
            {
                const nestedDirs = dirs.filter((otherDir) => { return otherDir !== dir && path.join(otherDir, path.sep).startsWith(path.join(dir, path.sep)); });
                const opJsons = helper.getFileNamesRecursive(dir, ".json");
                const opLocations = {};
                const opNames = [];
                opJsons.forEach((jsonLocation) =>
                {
                    const jsonName = path.basename(jsonLocation, ".json");
                    const opLocation = path.dirname(path.join(dir, jsonLocation));
                    if (nestedDirs.some((nestedDir) => { return path.join(opLocation, path.sep).startsWith(path.join(nestedDir, path.sep)); })) return;
                    if (opsUtil.isOpNameValid(jsonName) && !opLocations.hasOwnProperty(jsonName))
                    {
                        opLocations[jsonName] = opLocation;
                        if (fs.existsSync(path.join(opLocation, opsUtil.getOpFileName(jsonName)))) opNames.push(jsonName);
                    }
                });
                opNames.sort();
                dirInfo.opNames = opNames;
                dirInfo.opLocations = opLocations;
                dirInfo.numOps = opNames.length;
            }
            dirInfos.push(dirInfo);
        });
        return dirInfos;
    }

    /**
     * the namespace of an op decides where it is created, cloned or renamed to
     *
     * @param {String} opName
     * @param {String} [oldName] source op of clones and renames
     * @param {Boolean} [isRename]
     * @returns {{dir?: String, error?: String, text?: String}}
     */
    getOpTargetDir(opName, oldName = null, isRename = false)
    {
        const currentProjectDir = settings.getCurrentProjectDir();
        const coreDir = path.resolve(cables.getCoreOpsPath());

        // never base/, and nothing that is inside the asar of the packaged version
        const dirInfos = this.getOpDirs(settings.getCurrentProject()).filter((dirInfo) =>
        {
            if (path.resolve(dirInfo.dir) === coreDir) return false;
            return !(cables.isPackaged() && dirInfo.type === "dev");
        });
        const plainDirs = dirInfos.filter((dirInfo) => { return !dirInfo.namespace; });

        if (opsUtil.isLocalOp(opName) || opsUtil.isPatchOp(opName))
        {
            if (currentProjectDir) return { "dir": path.join(currentProjectDir, "ops") };
            const userDir = plainDirs.find((dirInfo) => { return dirInfo.type === "user"; });
            if (userDir) return { "dir": userDir.dir };
            return { "error": this.TARGET_ERROR_SAVE_PATCH, "text": "The patch has to be saved first, local and patch ops are stored next to it." };
        }

        const isNewVersion = oldName && opsUtil.getOpNameWithoutVersion(oldName) === opsUtil.getOpNameWithoutVersion(opName);
        let oldOpDir = null;
        if (oldName && (isRename || isNewVersion)) oldOpDir = opsUtil.getOpSourceDir(oldName);
        if (oldOpDir) oldOpDir = path.resolve(oldOpDir);

        // renames and new versions of core ops stay in base/, only in the dev version
        if (oldOpDir && !cables.isPackaged() && opsUtil.isCoreOp(opName) && oldOpDir.startsWith(path.join(coreDir, path.sep)))
        {
            return { "dir": path.dirname(oldOpDir) };
        }

        let namespaceDir = null;
        dirInfos.forEach((dirInfo) =>
        {
            if (!dirInfo.namespace || !opName.startsWith(dirInfo.namespace + ".")) return;
            if (!namespaceDir || dirInfo.namespace.length > namespaceDir.namespace.length) namespaceDir = dirInfo;
        });
        if (namespaceDir) return { "dir": namespaceDir.dir };

        // renames and new versions of ops in a dir without namespace stay where they are
        if (oldOpDir)
        {
            let oldDir = null;
            dirInfos.forEach((dirInfo) =>
            {
                if (!path.join(oldOpDir, path.sep).startsWith(path.join(dirInfo.dir, path.sep))) return;
                if (!oldDir || dirInfo.dir.length > oldDir.dir.length) oldDir = dirInfo;
            });
            if (oldDir && !oldDir.namespace) return { "dir": path.dirname(oldOpDir) };
        }

        if (plainDirs.length > 0) return { "dir": plainDirs[0].dir };
        if (!currentProjectDir) return { "error": this.TARGET_ERROR_SAVE_PATCH, "text": "The patch has to be saved first, or add an op directory via 'Manage Op Directories'." };
        return { "error": this.TARGET_ERROR_NO_OP_DIR, "text": "No op directory available for this op, add one via 'Manage Op Directories'." };
    }

    getAbsoluteOpDirFromHierarchy(opName)
    {
        const currentProject = settings.getCurrentProject();
        this.validateProjectCaches();
        if (!this._dirInfos)
        {
            this._signProjectCaches();
            this._dirInfos = this.getOpDirs(currentProject, true);
        }
        if (!this._dirInfos) return this._opsUtil.getOpSourceNoHierarchy(opName);

        for (let i = 0; i < this._dirInfos.length; i++)
        {
            const dirInfo = this._dirInfos[i];

            if (dirInfo.opLocations && dirInfo.opLocations.hasOwnProperty(opName))
            {
                return dirInfo.opLocations[opName];
            }
        }
        return this._opsUtil.getOpSourceNoHierarchy(opName);
    }

    invalidateProjectCaches()
    {
        this._dirInfos = null;
        this._projectOpDocs = null;
        this._projectCachesSignature = null;
    }

    /**
     * invalidates the project caches if anything changed on disk in the op directories of the project
     *
     * @param {Boolean} [force] check now, even if the last check just happened
     * @returns {Boolean} true if caches have been invalidated
     */
    validateProjectCaches(force = false)
    {
        if (!this._projectCachesSignature) return false;

        const now = Date.now();
        if (!force && (now - this._lastProjectCacheCheck) < this.CACHE_CHECK_INTERVAL) return false;
        this._lastProjectCacheCheck = now;

        if (this._getProjectOpDirsSignature() === this._projectCachesSignature) return false;
        this._log.info("op directories changed on disk, invalidating project caches");
        this.invalidateProjectCaches();
        return true;
    }

    _signProjectCaches()
    {
        // get this before reading any ops, changes while building the caches will then be picked up by the next check
        if (!this._projectCachesSignature) this._projectCachesSignature = this._getProjectOpDirsSignature();
    }

    _getProjectOpDirsSignature()
    {
        // core and extensions are taken care of by docsutil
        const opDirs = this.getProjectOpDirs(settings.getCurrentProject(), false, false);
        const signature = [];
        opDirs.forEach((opDir) => { this._addDirToSignature(opDir, signature); });
        return crypto
            .createHash("sha1")
            .update(signature.join("|"))
            .digest("hex");
    }

    _addDirToSignature(dir, signature)
    {
        let files = [];
        try
        {
            // the directory itself changes whenever files are added or removed
            signature.push(dir + ":" + fs.statSync(dir).mtimeMs);
            files = fs.readdirSync(dir);
        }
        catch (e)
        {
            return;
        }
        files.forEach((fileName) =>
        {
            if (fileName.startsWith(".") || fileName === "node_modules") return;
            const file = path.join(dir, fileName);
            try
            {
                const stats = fs.statSync(file);
                if (stats.isDirectory())
                {
                    this._addDirToSignature(file, signature);
                }
                else if (fileName.endsWith(".json") || fileName.endsWith(".md"))
                {
                    signature.push(file + ":" + stats.mtimeMs);
                }
            }
            catch (e) {}
        });
    }

    isOpInProjectDir(opName)
    {
        if (!this._projectOpDocs) return false;
        return this._projectOpDocs.some((opDoc) => { return opDoc.name === opName; });
    }

    getOpDocsInProjectDirs(project, filterOldVersions = false, filterDeprecated = false, rebuildCache = false)
    {
        if (rebuildCache)
        {
            this.invalidateProjectCaches();
        }
        else
        {
            this.validateProjectCaches();
        }
        const rebuiltProjectOpDocs = !this._projectOpDocs;
        if (!this._projectOpDocs)
        {
            // get these first, updating the core caches might invalidate the project caches
            const coreOpDocs = this._docsUtil.getOpDocs();
            this._signProjectCaches();
            const ops = {};
            const opDirs = this.getProjectOpDirs(project, false, false);

            opDirs.forEach((opDir) =>
            {
                if (fs.existsSync(opDir))
                {
                    try
                    {
                        const nestedDirs = opDirs.filter((otherDir) => { return otherDir !== opDir && path.join(otherDir, path.sep).startsWith(path.join(opDir, path.sep)); });
                        const opJsons = helper.getFilesRecursive(opDir, ".json");
                        for (let jsonPath in opJsons)
                        {
                            const opName = path.basename(jsonPath, ".json");
                            const opLocation = path.join(opDir, path.dirname(jsonPath), path.sep);
                            if (nestedDirs.some((nestedDir) => { return opLocation.startsWith(path.join(nestedDir, path.sep)); })) continue;
                            if (opsUtil.isOpNameValid(opName))
                            {
                                if (ops.hasOwnProperty(opName))
                                {
                                    if (!ops[opName].hasOwnProperty("overrides")) ops[opName].overrides = [];
                                    ops[opName].overrides.push(path.join(opDir, path.dirname(jsonPath)));
                                }
                                else
                                {
                                    try
                                    {
                                        const opDoc = jsonfile.readFileSync(path.join(opDir, jsonPath));
                                        opDoc.name = opName;
                                        const builtOpDoc = this._docsUtil.buildOpDocs(opName);
                                        if (builtOpDoc) ops[opName] = builtOpDoc;
                                    }
                                    catch (e)
                                    {
                                        this._log.warn("failed to parse opDoc for", opName, "from", jsonPath);
                                    }
                                }
                            }
                        }
                    }
                    catch (e)
                    {
                        e.dir = opDir;
                        throw e;
                    }

                }
            });
            let opDocs = Object.values(ops);

            // newer versions of core ops can be in the op dirs of the project, get the version info including
            // the versions in core, use copies of those so the version info in the core cache stays untouched
            const projectOpNames = new Set(opDocs.map((opDoc) => { return opDoc.nameNoVersion; }));
            const coreVersions = coreOpDocs
                .filter((opDoc) => { return projectOpNames.has(opDoc.nameNoVersion) && !ops.hasOwnProperty(opDoc.name); })
                .map((opDoc) => { return { ...opDoc }; });
            opDocs = this._opsUtil.addVersionInfoToOps(opDocs.concat(coreVersions), true).slice(0, opDocs.length);
            this._projectOpDocs = opDocs;
        }
        let filteredOpDocs = [];
        if (filterDeprecated || filterOldVersions)
        {
            for (let i = 0; i < this._projectOpDocs.length; i++)
            {
                const opDoc = this._projectOpDocs[i];
                if (filterOldVersions && this._opsUtil.isOpOldVersion(opDoc.name, this._projectOpDocs)) continue;
                if (filterDeprecated && this._opsUtil.isDeprecated(opDoc.name)) continue;
                filteredOpDocs.push(opDoc);
            }
        }
        else
        {
            filteredOpDocs = this._projectOpDocs;
        }
        this._docsUtil.addOpsToLookup(this._projectOpDocs);
        // project op dirs have been read again, also drop ops that were deleted on disk
        if (rebuiltProjectOpDocs) this._docsUtil.removeMissingOpsFromLookup();
        return filteredOpDocs;
    }

    /**
     * @param {Object} project
     * @param {String} collectionName
     * @returns {Object[]}
     */
    getCollectionOpDocsInProjectDirs(project, collectionName)
    {
        const name = this._opsUtil.getCollectionName(collectionName);
        return this.getOpDocsInProjectDirs(project).filter((opDoc) => { return this._opsUtil.getCollectionName(opDoc.name) === name; });
    }

    /**
     *
     * @param {Project} project
     * @returns {{opsDirs: String[], coreFile: String, libsDir: String, corelibsDir: String, assetLibraryDir: String}}
     */
    getBuildOptions(project)
    {
        let opsDirs = this.getProjectOpDirs(project);
        opsDirs = opsDirs.concat(this.getNamespaceOpDirs(cables.getExtensionOpsPath()));
        opsDirs.push(cables.getCoreOpsPath());
        opsDirs = helper.uniqueArray(opsDirs);
        return {
            "opsDirs": opsDirs,
            "coreFile": path.join(cables.getUiDistPath(), "js/cables.js"),
            "libsDir": cables.getLibsPath(),
            "corelibsDir": cables.getCoreLibsPath(),
            "assetLibraryDir": cables.getAssetLibraryPath()
        };
    }

    /**
     *
     * @param {Object} project
     * @returns {String[]}
     */
    getUnusedCollectionsInProjectDirs(project)
    {
        const usedCollections = [];
        if (project && project.ops)
        {
            const usedOps = project.ops.concat(this._subPatchOpUtil.getOpsUsedInSubPatches(project));
            usedOps.forEach((op) =>
            {
                const opName = this._opsUtil.getOpNameById(op.opId) || op.objName;
                if (opName) usedCollections.push(this._opsUtil.getCollectionName(opName));
            });
        }

        const unusedCollections = [];
        this.getOpDocsInProjectDirs(project).forEach((opDoc) =>
        {
            if (!this._opsUtil.isExtensionOp(opDoc.name) && !this._opsUtil.isTeamOp(opDoc.name)) return;
            const collectionName = this._opsUtil.getCollectionName(opDoc.name);
            if (usedCollections.includes(collectionName) || unusedCollections.includes(collectionName)) return;
            unusedCollections.push(collectionName);
        });
        return unusedCollections;
    }

    getExportTargetPath(project)
    {
        return settings.getDownloadPath();
    }
}
export default new ProjectsUtil(utilProvider);
