// eslint-disable-next-line import/no-extraneous-dependencies
import { app, desktopCapturer, ipcMain, net, shell } from "electron";
import fs from "fs";
import path from "path";
import mkdirp from "mkdirp";
import { promisify } from "util";
import zlib from "zlib";

import jsonfile from "jsonfile";
import sanitizeFileName from "sanitize-filename";
import { utilProvider } from "cables-shared-api";
import { createRequire } from "module";
import cables from "../cables.js";
import logger from "../utils/logger.js";
import doc from "../utils/doc_util.js";
import helper from "../utils/helper_util.js";
import opsUtil from "../utils/ops_util.js";
import subPatchOpUtil from "../utils/subpatchop_util.js";
import settings from "./electron_settings.js";
import projectsUtil from "../utils/projects_util.js";
import electronApp from "./main.js";
import filesUtil from "../utils/files_util.js";
import libsUtil from "../utils/libs_util.js";
import PatchExportElectron from "../export/export_patch_electron.js";
import HtmlExportElectron from "../export/export_html_electron.js";
import OgrafExportElectron from "../export/export_ograf_electron.js";
import storageUtil from "../utils/storage_util.js";

const STANDALONE_EXTENSION = "Ops.Extension.Standalone";

/**
 * @template [T=any]
 * @typedef {import("cables-shared-client").ApiResponse<T>} ApiResponse
 */

/** @typedef {import("cables-shared-client").OpDoc} OpDoc */

/**
 * @typedef ApiErrorResponse
 * @property {Boolean} error
 * @property {String} msg
 * @property {String} level
 * @property {any} [data]
 */

class ElectronApi
{
    // stored values of user settings that are only overridden for presentation mode
    #presentationModeUserSettings = null;

    constructor()
    {
        this._log = logger;
        this._removedOpDocs = [];
    }

    init()
    {
        ipcMain.handle("talkerMessage", async (event, cmd, data, topicConfig = {}) =>
        {
            try
            {
                return this.talkerMessage(cmd, data, topicConfig);
            }
            catch (e)
            {
                return this.error(e.message, e);
            }
        });

        ipcMain.on("platformSettings", (event, _cmd, _data) =>
        {
            settings.set("buildInfo", settings.getBuildInfo(), true);
            settings.set("openFullscreen", electronApp.openFullscreen(), true);
            settings.set("maximizeRenderer", electronApp.maximizeRenderer(), true);

            if (settings.get("openFullscreen") || settings.get("maximizeRenderer"))
            {
                this._log.info("skipping tour/hints in presentation mode");

                // stored settings must not be changed by presentation mode
                const userSettings = { ...settings.getUserSettings() };
                if (!this.#presentationModeUserSettings)
                {
                    this.#presentationModeUserSettings = {
                        "introCompleted": userSettings.introCompleted,
                        "showTipps": userSettings.showTipps
                    };
                }
                userSettings.introCompleted = true;
                userSettings.showTipps = false;
                settings.set("userSettings", userSettings, true);
                settings.set("presentationMode", true, true);
            }
            event.returnValue = settings.getAll();
        });

        ipcMain.on("cablesConfig", (event, _cmd, _data) =>
        {
            event.returnValue = cables.getConfig();
        });

        ipcMain.on("getStartupLog", (event, _cmd, _data) =>
        {
            event.returnValue = this._log.startUpLog || [];
        });

        ipcMain.on("getOpProblems", (event, _cmd, _data) =>
        {
            event.returnValue = doc.getOpProblems();
        });

        ipcMain.on("getOpDir", (event, data) =>
        {
            let opName = opsUtil.getOpNameById(data.opId);
            if (!opName) opName = data.opName;
            event.returnValue = opsUtil.getOpAbsolutePath(opName);
        });

        ipcMain.on("getOpModuleDir", (event, data) =>
        {
            let opName = opsUtil.getOpNameById(data.opId);
            if (!opName) opName = data.opName;
            const opDir = opsUtil.getOpAbsolutePath(opName);
            event.returnValue = path.join(opDir, "node_modules", data.moduleName);
        });

        ipcMain.on("getOpModuleLocation", (event, data) =>
        {
            let opName = opsUtil.getOpNameById(data.opId);
            if (!opName) opName = data.opName;
            const opDir = opsUtil.getOpAbsolutePath(opName);
            const moduleDir = path.join(opDir, "node_modules");
            const moduleRequire = createRequire(moduleDir);
            if (moduleRequire)
            {
                try
                {
                    let location = moduleRequire.resolve(data.moduleName);
                    if (data.asUrl) location = helper.pathToFileURL(location);
                    event.returnValue = location;
                }
                catch (e)
                {
                    event.returnValue = null;
                }
            }
            else
            {
                event.returnValue = null;
            }
        });

        ipcMain.on("getOpModules", (event, data) =>
        {
            let deps = [];
            if (!data.opName) return [];
            const opName = data.opName;
            const opDocFile = opsUtil.getOpAbsoluteJsonFilename(opName);
            if (fs.existsSync(opDocFile))
            {
                let opDoc = jsonfile.readFileSync(opDocFile);
                if (opDoc)
                {
                    deps = opDoc.dependencies || [];
                }
            }
            event.returnValue = deps.filter((dep) => { return dep.type === "npm"; }).map((dep) => { return dep.src[0]; });
        });

        ipcMain.on("closeApplication", () =>
        {
            electronApp.quit();
        });

        ipcMain.on("setSerialPort", (event, arg) =>
        {
            electronApp.setSelectedSerialPort(arg);
        });

        ipcMain.handle("getSerialPorts", async () =>
        {
            await electronApp.getSerialPorts();
        });
    }

    async _getRawDesktopSources(data)
    {
        const opts = data || {
            "types": ["window", "screen"],
            "thumbnailSize": { "width": 0, "height": 0 }
        };
        const sources = await desktopCapturer.getSources(opts);
        return sources.map((source) =>
        {
            return {
                "id": source.id,
                "name": source.name
            };
        });
    }

    /**
     *
     * @param {String} newName
     * @param {Object} [patchData]
     * @returns {Promise<Boolean>}
     */
    async _saveNewProjectFile(newName, patchData = null)
    {
        const currentProjectDir = settings.getCurrentProjectDir();
        if (currentProjectDir) newName = path.join(currentProjectDir, newName);
        const newProjectFile = await electronApp.saveProjectFileDialog(newName);
        if (!newProjectFile) return false;
        projectsUtil.writeProjectToFile(newProjectFile, settings.getCurrentProject(), patchData);
        this.loadProject(newProjectFile);
        return true;
    }

    async talkerMessage(cmd, data, topicConfig = {})
    {
        let response = null;
        if (!cmd) return this.error("UNKNOWN_COMMAND", null, "warn");
        if (typeof this[cmd] === "function")
        {
            if (topicConfig.needsProjectFile && !settings.getCurrentProjectFile())
            {
                const newName = data && data.name ? data.name : projectsUtil.getNewProjectName();
                const patchData = cmd === "savePatch" && data ? data : null;
                const saved = await this._saveNewProjectFile(newName, patchData);
                if (!saved) return this.error("CANCELLED", "no patch selected", "info");
            }
            return this[cmd](data);
        }
        else
        {
            this._log.warn("no method for talkerMessage", cmd);
        }
        return response;
    }

    getOpInfo(data)
    {
        const opName = opsUtil.getOpNameById(data.opName) || data.opName;
        const numChangelogEntries = data.cl || 5;

        let warns = [];
        try
        {
            const currentProject = settings.getCurrentProject();
            if (currentProject)
            {
                let opDocs = projectsUtil.getOpDocsInProjectDirs(currentProject);
                opDocs = opDocs.filter((opDoc) => { return opDoc.name === opName; });
                opDocs.forEach((opDoc) =>
                {
                    if (opDoc.overrides)
                    {
                        opDoc.overrides.forEach((override) =>
                        {
                            warns.push({
                                "type": "project",
                                "id": "",
                                "text": "<a onclick=\"CABLESUILOADER.talkerAPI.send('openDir', { 'dir': '" + override + "'});\"><span class=\"icon icon-folder\"></span> this op overrides another op</a>"
                            });
                        });
                    }
                });
            }

            warns = warns.concat(opsUtil.getOpCodeWarnings(opName));

            if (opsUtil.isOpNameValid(opName))
            {
                const result = { "warns": warns };
                result.attachmentFiles = opsUtil.getAttachmentFiles(opName);

                const opDocs = doc.getDocForOp(opName);
                let changelogEntries = [];
                if (opDocs)
                {
                    if (opDocs.changelog)
                    {
                        // copy array to not modify reference
                        changelogEntries = changelogEntries.concat(opDocs.changelog);
                        if (data.sort === "asc")
                        {
                            changelogEntries.sort((a, b) => { return a.date - b.date; });
                        }
                        else
                        {
                            changelogEntries.sort((a, b) => { return b.date - a.date; });
                        }
                        result.changelog = changelogEntries.slice(0, numChangelogEntries);
                    }

                    if (opDocs.credits) result.credits = opDocs.credits;
                }
                return this.success("OK", result, true);
            }
            else
            {
                const result = { "warns": [] };
                result.attachmentFiles = [];
                return this.success("OK", result, true);
            }
        }
        catch (e)
        {
            this._log.warn("error when getting opinfo", opName, e.message);
            const result = { "warns": warns };
            result.attachmentFiles = [];
            return this.success("OK", result, true);
        }
    }

    async savePatch(patch)
    {
        const currentProject = settings.getCurrentProject();
        const currentProjectFile = settings.getCurrentProjectFile();

        const re = {
            "msg": "PROJECT_SAVED"
        };
        currentProject.updated = new Date();
        currentProject.updatedByUser = settings.getCurrentUser().username;
        projectsUtil.writeProjectToFile(currentProjectFile, currentProject, patch);
        this.loadProject(currentProjectFile);
        re.updated = currentProject.updated.toJSON();
        re.updatedByUser = currentProject.updatedByUser;
        re.currentPatchDir = currentProjectFile;
        return this.success("OK", re, true);
    }

    async patchCreateBackup()
    {
        const re = {
            "msg": "BACKUP_CREATED"
        };
        const currentProject = settings.getCurrentProject();
        const currentProjectDir = settings.getCurrentProjectDir();
        let suggestedPath = null;
        if (currentProjectDir)
        {
            suggestedPath = currentProjectDir;
            if (currentProject.name) suggestedPath = path.join(suggestedPath, currentProject.name.toLowerCase() + "_backup");
        }
        const projectFile = await electronApp.saveProjectFileDialog(suggestedPath);
        if (!projectFile)
        {
            logger.info("no backup file chosen");
            return this.error("no backup file chosen", null, "info");
        }

        const backupProject = projectsUtil.getBackup(currentProject);
        fs.writeFileSync(projectFile, JSON.stringify(backupProject));
        return this.success("OK", re, true);
    }

    getPatch()
    {
        const patchPath = settings.getCurrentProjectFile();
        const currentUser = settings.getCurrentUser();
        let currentProject = settings.getCurrentProject();

        const templateProject = projectsUtil.generateNewProject(settings.getCurrentUser());

        if (patchPath && fs.existsSync(patchPath))
        {
            currentProject = fs.readFileSync(patchPath);
            currentProject = JSON.parse(currentProject.toString("utf-8"));
            currentProject = { ...templateProject, ...currentProject };
            if (!currentProject.hasOwnProperty("userList")) currentProject.userList = [currentUser];
            if (!currentProject.hasOwnProperty("teams")) currentProject.teams = [];

        }
        else
        {
            if (!currentProject)
            {
                this.loadProject(patchPath, templateProject);
                currentProject = templateProject;
            }
        }
        currentProject.allowEdit = true;
        currentProject.summary = currentProject.summary || {};
        currentProject.summary.title = currentProject.name;
        currentProject.summary.allowEdit = true;
        return this.success("OK", currentProject, true);
    }

    getPatchSummary()
    {
        return this.success("OK", projectsUtil.getSummary(settings.getCurrentProject()));
    }

    async newPatch()
    {
        await electronApp.openPatch(null, false);
        return this.success("OK", true, true);
    }

    fileUpload(data)
    {
        const target = cables.getAssetPath();
        if (!data.fileStr) return;
        if (!data.filename)
        {
            return;
        }
        let saveAs = data.filename;
        if (!path.isAbsolute(data.filename)) saveAs = path.join(target, path.join("/", data.filename));
        const buffer = Buffer.from(data.fileStr.split(",")[1], "base64");
        fs.writeFileSync(saveAs, buffer);
        return this.success("OK", { "filename": path.basename(saveAs) }, true);
    }

    async getAllProjectOps()
    {
        const currentUser = settings.getCurrentUser();
        const project = settings.getCurrentProject();

        let opDocs = [];

        if (!project)
        {
            return this.success("OK", opDocs, true);
        }

        let projectOps = [];
        let projectNamespaces = [];

        // add all userops of the current user
        if (currentUser)
        {
            projectNamespaces.push(opsUtil.getUserNamespace(currentUser));
        }

        let coreOpDocs = doc.getOpDocs();

        // add all the patchops of the current patch
        const patchOps = opsUtil.getPatchOpsNamespaceForProject(project);
        if (patchOps) projectNamespaces.push(patchOps);

        // add all collections (teamops/extensions/patchops) used in project
        const extensionNames = projectsUtil.getCollectionNamespacesUsedInProject(project);
        projectNamespaces = projectNamespaces.concat(extensionNames);

        let usedOpIds = [];
        // add all ops that are used in the toplevel of the project, save them as used
        project.ops.forEach((projectOp) =>
        {
            projectOps.push((opsUtil.getOpNameById(projectOp.opId)));
            usedOpIds.push(projectOp.opId);
        });

        // add all ops in any of the project op directory
        let allOtherDirsDocs = projectsUtil.getOpDocsInProjectDirs(project);
        if (allOtherDirsDocs)
        {
            allOtherDirsDocs = opsUtil.addVersionInfoToOps(allOtherDirsDocs);
            coreOpDocs = coreOpDocs.concat(allOtherDirsDocs);
        }

        // filter unused collections
        const unusedCollections = projectsUtil.getUnusedCollectionsInProjectDirs(project);
        const otherDirsDocs = projectsUtil.getOpDocsInProjectDirs(project, true, true).filter((opDoc) => { return !unusedCollections.includes(opsUtil.getCollectionName(opDoc.name)); });
        const otherDirsOps = otherDirsDocs.map((opDoc) => { return opDoc.name; });
        projectOps = projectOps.concat(otherDirsOps);

        // now we should have all the ops that are used in the project, walk subPatchOps
        // recursively to get their opdocs
        const subPatchOps = subPatchOpUtil.getOpsUsedInSubPatches(project);
        subPatchOps.forEach((subPatchOp) =>
        {
            const opName = opsUtil.getOpNameById(subPatchOp.opId);
            const nsName = opsUtil.getCollectionNamespace(opName);
            projectOps.push(opName);
            if (opsUtil.isCollection(nsName)) projectNamespaces.push(nsName);
            usedOpIds.push(subPatchOp.opId);
        });

        projectOps = helper.uniqueArray(projectOps);
        usedOpIds = helper.uniqueArray(usedOpIds);
        projectNamespaces = helper.uniqueArray(projectNamespaces);
        projectOps.forEach((opName) =>
        {
            let opDoc = doc.getDocForOp(opName, coreOpDocs);
            if (opDoc)
            {
                if (!opDoc.name) opDoc.name = opName;
                opDocs.push(opDoc);
            }
        });

        // get opdocs for all the collected ops
        opDocs = opsUtil.addOpDocsForCollections(projectNamespaces, opDocs);
        opDocs.forEach((opDoc) =>
        {
            if (usedOpIds.includes(opDoc.id)) opDoc.usedInProject = true;
        });

        opDocs = doc.makeReadable(opDocs);
        opDocs = opsUtil.addPermissionsToOps(opDocs, currentUser, [], project);
        opDocs = this._addAllVersionInfoToOps(opDocs);

        return this.success("OK", opDocs, true);
    }

    /**
     * versions of an op can be in core and in the op dirs of the project, update the version info
     * of the given docs comparing them to all of these, the cached docs stay untouched
     *
     * @param {Array} opDocs readable docs, see makeReadable
     * @returns {Array}
     */
    _addAllVersionInfoToOps(opDocs)
    {
        const currentProject = settings.getCurrentProject();
        const opNames = new Set(opDocs.map((opDoc) => { return opDoc.name; }));
        const namesNoVersion = new Set(opDocs.map((opDoc) => { return opsUtil.getOpNameWithoutVersion(opDoc.name); }));
        const otherVersions = doc.getOpDocs()
            .concat(currentProject ? projectsUtil.getOpDocsInProjectDirs(currentProject) : [])
            .filter((opDoc) => { return namesNoVersion.has(opDoc.nameNoVersion) && !opNames.has(opDoc.name); })
            .map((opDoc) => { return { ...opDoc }; });

        // this also hides old versions in opselect
        opsUtil.addVersionInfoToOps(opDocs.concat(otherVersions), true);
        return opDocs;
    }

    async getOpDocsAll()
    {
        const currentProject = settings.getCurrentProject();
        // the editor keeps these until the next reload
        doc.validateOpCaches(true);
        projectsUtil.validateProjectCaches(true);
        // ops in core and project dirs can be versions of each other, get the version info from all of them
        const projectDirDocs = projectsUtil.getOpDocsInProjectDirs(currentProject);
        const versionedDocs = doc.makeReadable(doc.getOpDocs().concat(projectDirDocs));
        const standaloneDocs = doc.makeReadable(doc.getCollectionOpDocs(STANDALONE_EXTENSION));
        let cleanDocs = opsUtil.addVersionInfoToOps(versionedDocs.concat(standaloneDocs), true);
        cleanDocs = cleanDocs.filter((opDoc) => { return !opDoc.oldVersion && !opsUtil.isDeprecated(opDoc.name); });

        const unusedCollections = projectsUtil.getUnusedCollectionsInProjectDirs(currentProject);
        const projectDirOpNames = projectDirDocs.map((opDoc) => { return opDoc.name; });
        const collapsedCollections = {};
        cleanDocs = cleanDocs.filter((opDoc) =>
        {
            if (!projectDirOpNames.includes(opDoc.name)) return true;
            const collectionName = opsUtil.getCollectionName(opDoc.name);
            if (!unusedCollections.includes(collectionName)) return true;
            if (!collapsedCollections[collectionName]) collapsedCollections[collectionName] = [];
            collapsedCollections[collectionName].push(opDoc.name);
            return false;
        });
        cleanDocs = opsUtil.addPermissionsToOps(cleanDocs, null);
        const removedDocs = [];
        for (let i = 0; i < this._removedOpDocs.length; i++)
        {
            const removedDoc = this._removedOpDocs[i];
            const addedAgain = cleanDocs.some((opDoc) => { return opDoc.id === removedDoc.id; });
            if (!addedAgain) removedDocs.push(removedDoc);
        }
        this._removedOpDocs = [];
        cleanDocs = cleanDocs.concat(removedDocs);
        const publicOnly = cables.isPackaged();
        let extensions = await doc.getAllExtensionDocs(true, true, publicOnly);
        extensions = extensions.filter((extension) => { return extension.name !== STANDALONE_EXTENSION; });
        const teamNamespaces = [];
        Object.keys(collapsedCollections).forEach((collectionName) =>
        {
            const opNames = collapsedCollections[collectionName];
            const collectionNamespace = collectionName.endsWith(".") ? collectionName : collectionName + ".";
            const coreExtension = extensions.find((extension) => { return extension.name === collectionNamespace; });
            if (coreExtension)
            {
                coreExtension.ops = helper.uniqueArray(coreExtension.ops.concat(opNames));
                coreExtension.numOps = coreExtension.ops.length;
                return;
            }

            const isTeam = opsUtil.isTeamNamespace(collectionName);
            let shortName = opsUtil.getExtensionShortName(collectionName);
            if (isTeam) shortName = opsUtil.getTeamNamespaceShortName(collectionName);
            const collectionDoc = {
                "name": collectionNamespace,
                "summary": "",
                "shortName": shortName,
                "nameSpace": collectionNamespace,
                "shortNameDisplay": shortName,
                "numOps": opNames.length,
                "ops": opNames
            };
            if (isTeam) teamNamespaces.push(collectionDoc);
            else extensions.push(collectionDoc);
        });
        const libs = projectsUtil.getAvailableLibs(currentProject);
        const coreLibs = projectsUtil.getCoreLibs();

        return this.success("OK", {
            "opDocs": cleanDocs,
            "extensions": extensions,
            "teamNamespaces": teamNamespaces,
            "libs": libs,
            "coreLibs": coreLibs
        }, true);
    }

    async getOpDocs(data)
    {
        const opIdentifier = data.opIdentifier || data;
        const opName = opsUtil.getOpNameById(opIdentifier) || opIdentifier;
        if (!opName)
        {
            return {};
        }
        const result = {};
        result.opDocs = [];

        const allDocs = doc.getOpDocs();
        const opDoc = doc.getDocForOp(opName, allDocs);
        result.content = "No docs yet...";

        const opDocs = [];
        if (opDoc)
        {
            const currentProject = settings.getCurrentProject();
            const projectOps = projectsUtil.getOpDocsInProjectDirs(currentProject);
            const projectOp = projectOps.find((op) => { return op.name === opName; });
            if (projectOp)
            {
                opDocs.push(projectOp);
            }
            else
            {
                opDocs.push(opDoc);
            }
            if (opDoc.dependencies)
            {
                const opPackages = opsUtil.getOpNpmPackages(opName);
                const packageDir = opsUtil.getOpAbsolutePath(opName);
                result.dependenciesOutput = await electronApp.installPackages(packageDir, opPackages, opName);
            }
            const nameNoVersion = opsUtil.getOpNameWithoutVersion(opName);
            const otherVersions = {};
            allDocs.concat(projectOps).forEach((versionDoc) =>
            {
                if (versionDoc.name !== opName && opsUtil.getOpNameWithoutVersion(versionDoc.name) === nameNoVersion) otherVersions[versionDoc.name] = versionDoc;
            });

            const versionDocs = this._addAllVersionInfoToOps(doc.makeReadable(opDocs.concat(Object.values(otherVersions))));
            result.opDocs = opsUtil.addPermissionsToOps(versionDocs, null);
            return this.success("OK", result, true);
        }
        else
        {
            const opId = opsUtil.isOpId(opIdentifier) ? opIdentifier : opsUtil.getOpIdByObjName(opName);
            doc.removeOpNameFromLookup(opName);
            const errorVars = await helper.getOpNotFoundErrorVars(opIdentifier, doc.getOpHistoryEntry(opId));
            return this.error("Could not find op: " + opName, errorVars, "warn");
        }
    }

    saveOpCode(data)
    {
        const opName = opsUtil.getOpNameById(data.opname);
        const code = data.code;
        let returnedCode = code;

        const format = opsUtil.validateAndFormatOpCode(code);

        if (format.error)
        {
            const {
                line,
                message
            } = format.message;
            this._log.info({
                "line": line,
                "message": message
            });
            return {
                "error": {
                    "line": line,
                    "message": message
                }
            };
        }
        const formatedCode = format.formatedCode;
        if (data.format || opsUtil.isCoreOp(opName))
        {
            returnedCode = formatedCode;
        }
        returnedCode = opsUtil.updateOpCode(opName, settings.getCurrentUser(), returnedCode);
        return this.success("OK", { "opFullCode": returnedCode }, true);
    }

    getOpCode(data)
    {
        const opName = opsUtil.getOpNameById(data.opId || data.opname) || data.opname;
        if (opsUtil.opExists(opName))
        {
            filesUtil.registerOpChangeListeners([opName]);
            let code = opsUtil.getOpCode(opName);
            return this.success("OK", {
                "name": opName,
                "id": data.opId,
                "code": code
            }, true);
        }
        else
        {
            let code = "//empty file...";
            return this.success("OK", {
                "name": opName,
                "id": null,
                "code": code
            }, true);
        }
    }

    async opAttachmentAdd(data)
    {
        const opName = opsUtil.getOpNameById(data.opname) || data.opname;
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        const attName = data.name;
        let content = "hello attachment";
        if (attName.endsWith(".js")) content = "console.log('hello attachment');";
        const p = opsUtil.addAttachment(opName, "att_" + attName, content);
        this._log.info("created attachment!", p);
        doc.updateOpDocs(opName);
        this.success("OK");
    }

    async opAttachmentDelete(data)
    {
        const opName = opsUtil.getOpNameById(data.opname) || data.opname;
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        const attName = data.name;
        opsUtil.deleteAttachment(opName, attName);
        this.success("OK");
    }

    async opAddCoreLib(data)
    {
        const opName = opsUtil.getOpNameById(data.opname) || data.opname;
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        const libName = sanitizeFileName(data.name);
        const opFilename = opsUtil.getOpJsonPath(opName);
        const libFilename = cables.getCoreLibsPath() + libName;
        const existsLib = fs.existsSync(libFilename + ".js");
        if (!existsLib)
        {
            return this.error("LIB_NOT_FOUND");
        }

        try
        {
            const obj = jsonfile.readFileSync(opFilename);
            obj.coreLibs = obj.coreLibs || [];

            if (obj.coreLibs.indexOf(libName) === -1) obj.coreLibs.push(libName);

            try
            {
                storageUtil.writeOpJsonFileSync(opFilename, obj);
                doc.updateOpDocs(opName);
                return this.success("OK", {});
            }
            catch (writeErr)
            {
                return this.error("WRITE_ERROR");
            }
        }
        catch (err)
        {
            return this.error("UNKNOWN_ERROR");
        }
    }

    async opAddLib(data)
    {
        const opName = opsUtil.getOpNameById(data.opname) || data.opname;
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        const libName = sanitizeFileName(data.name);

        const filename = opsUtil.getOpJsonPath(opName);

        const libExists = libsUtil.libExists(libName);
        if (!libExists)
        {
            return this.error("LIB_NOT_FOUND");
        }

        try
        {
            const obj = jsonfile.readFileSync(filename);
            obj.libs = obj.libs || [];

            if (obj.libs.indexOf(libName) === -1) obj.libs.push(libName);

            try
            {
                storageUtil.writeOpJsonFileSync(filename, obj);
                doc.updateOpDocs(opName);
                return this.success("OK");
            }
            catch (writeErr)
            {
                return this.error("WRITE_ERROR");
            }
        }
        catch (err)
        {
            return this.error("UNKNOWN_ERROR");
        }
    }

    async opRemoveLib(data)
    {
        const opName = opsUtil.getOpNameById(data.opname) || data.opname;
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        const libName = sanitizeFileName(data.name);

        const filename = opsUtil.getOpJsonPath(opName);

        try
        {
            const obj = jsonfile.readFileSync(filename);
            obj.libs = obj.libs || [];

            if (obj.libs.includes(libName)) obj.libs = obj.libs.filter((lib) => { return lib !== libName; });

            try
            {
                storageUtil.writeOpJsonFileSync(filename, obj);
                doc.updateOpDocs(opName);
                return this.success("OK");
            }
            catch (writeErr)
            {
                return this.error("WRITE_ERROR");
            }
        }
        catch (err)
        {
            return this.error("UNKNOWN_ERROR");
        }
    }

    async opRemoveCoreLib(data)
    {
        const opName = opsUtil.getOpNameById(data.opname) || data.opname;
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        const libName = sanitizeFileName(data.name);
        const opFilename = opsUtil.getOpJsonPath(opName);

        try
        {
            const obj = jsonfile.readFileSync(opFilename);
            obj.coreLibs = obj.coreLibs || [];

            if (obj.coreLibs.includes(libName)) obj.coreLibs = obj.coreLibs.filter((lib) => { return lib !== libName; });

            try
            {
                storageUtil.writeOpJsonFileSync(opFilename, obj);
                doc.updateOpDocs(opName);
                return this.success("OK");
            }
            catch (writeErr)
            {
                return this.error("WRITE_ERROR");
            }
        }
        catch (err)
        {
            return this.error("UNKNOWN_ERROR");
        }
    }

    async opAttachmentGet(data)
    {
        const opName = opsUtil.getOpNameById(data.opname) || data.opname;
        const attName = data.name;
        const content = opsUtil.getAttachment(opName, attName);
        return this.success("OK", { "content": content }, true);
    }

    async getCollectionOpDocs(data)
    {
        let opDocs = [];
        const collectionName = data.name;
        const currentUser = settings.getCurrentUser();
        if (collectionName)
        {
            const opNames = opsUtil.getCollectionOpNames(collectionName, true);
            opDocs = opsUtil.addOpDocsForCollections(opNames, opDocs);
            const projectDirDocs = projectsUtil.getCollectionOpDocsInProjectDirs(settings.getCurrentProject(), collectionName);
            const projectDirOpNames = projectDirDocs.map((opDoc) => { return opDoc.name; });
            opDocs = opDocs.filter((opDoc) => { return !projectDirOpNames.includes(opDoc.name); });
            opDocs = opDocs.concat(projectDirDocs.map((opDoc) => { return { ...opDoc }; }));
            opDocs = opsUtil.addVersionInfoToOps(opDocs);
            opDocs = opsUtil.addPermissionsToOps(opDocs, currentUser);
        }
        return this.success("OK", { "opDocs": doc.makeReadable(opDocs) }, true);
    }

    getBuildInfo()
    {
        return this.success("OK", settings.getBuildInfo(), true);
    }

    formatOpCode(data)
    {
        const code = data.code;
        if (code)
        {
            const format = opsUtil.validateAndFormatOpCode(code);
            return this.success("OK", {
                "opFullCode": format.formatedCode
            }, true);
        }
        else
        {
            return this.success("OK", {
                "opFullCode": ""
            }, true);
        }
    }

    saveUserSettings(data)
    {
        if (data && data.settings)
        {
            let userSettings = data.settings;
            if (this.#presentationModeUserSettings)
            {
                // the editor got the presentation mode values, store the original ones instead
                userSettings = { ...userSettings };
                Object.keys(this.#presentationModeUserSettings).forEach((key) =>
                {
                    const storedValue = this.#presentationModeUserSettings[key];
                    if (storedValue === undefined) delete userSettings[key];
                    else userSettings[key] = storedValue;
                });
            }
            settings.setUserSettings(userSettings);
        }
    }

    checkProjectUpdated(data)
    {
        const project = settings.getCurrentProject();
        if (project)
        {
            return this.success("OK", {
                "updated": null,
                "updatedByUser": project.updatedByUser,
                "buildInfo": project.buildInfo,
                "maintenance": false,
                "disallowSave": false
            }, true);
        }
        else
        {
            return this.success("OK", {
                "updated": "",
                "updatedByUser": "",
                "buildInfo": settings.getBuildInfo(),
                "maintenance": false,
                "disallowSave": false
            }, true);
        }
    }

    getChangelog(data)
    {
        const obj = {};
        obj.items = [];
        obj.ts = Date.now();
        return this.success("OK", obj, true);
    }

    opAttachmentSave(data)
    {
        let opName = data.opname;
        if (opsUtil.isOpId(data.opname)) opName = opsUtil.getOpNameById(data.opname);
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        const result = opsUtil.updateAttachment(opName, data.name, data.content, false);
        return this.success("OK", result, true);
    }

    setIconSaved()
    {
        electronApp.setDocumentEdited(false);
        electronApp.updateTitle();
    }

    setIconUnsaved()
    {
        if (settings.getCurrentProject()) electronApp.setDocumentEdited(true);
        electronApp.updateTitle(true);
    }

    saveScreenshot(data)
    {
        const currentProject = settings.getCurrentProject();
        if (!currentProject || !data || !data.screenshot)
        {
            return this.error("NO_PROJECT");
        }
        currentProject.screenshot = data.screenshot;
        projectsUtil.writeProjectToFile(settings.getCurrentProjectFile(), currentProject);
        return this.success("OK", { "msg": "OK" }, true);
    }

    getFilelist(data)
    {
        let files;
        switch (data.source)
        {
        case "patch":
            files = filesUtil.getPatchFiles();
            break;
        case "lib":
            files = filesUtil.getLibraryFiles();
            break;
        default:
            files = [];
            break;
        }
        return this.success("OK", files, true);
    }

    getFileDetails(data)
    {
        let filePath = helper.fileURLToPath(data.filename);
        const fileDb = filesUtil.getFileDb(filePath, settings.getCurrentProject(), settings.getCurrentUser(), new Date().getTime());
        return this.success("OK", filesUtil.getFileInfo(fileDb), true);
    }

    getLibraryFileInfo(data)
    {
        const fileName = filesUtil.realSanitizeFilename(data.filename);
        const fileCategory = filesUtil.realSanitizeFilename(data.fileCategory);

        const filePath = path.join(fileCategory, fileName);
        const libraryPath = cables.getAssetLibraryPath();
        const finalPath = path.join(libraryPath, filePath);

        if (!fs.existsSync(finalPath))
        {
            return this.success("OK", {}, true);
        }
        else
        {
            const infoFileName = finalPath + ".fileinfo.json";
            let filename = "";

            if (fs.existsSync(infoFileName)) filename = infoFileName;

            if (filename === "")
            {
                return this.success("OK", {}, true);
            }
            else
            {
                const fileInfo = JSON.parse(fs.readFileSync(filename));
                return this.success("OK", fileInfo, true);
            }
        }
    }

    checkOpName(data)
    {
        const opDocs = doc.getOpDocs(false, false);
        const newName = encodeURIComponent(data.v);
        const sourceName = data.sourceName || null;
        const currentUser = settings.getCurrentUser();
        const project = settings.getCurrentProject();
        const fromRename = data.rename;
        const result = this._getFullRenameResponse(opDocs, newName, sourceName, currentUser, project, true, fromRename);
        result.checkedName = newName;
        return this.success("OK", result, true);
    }

    /**
     * get the patches of a public/unlisted patchlist, op test patchlists are always loaded from the dev server (no api key needed)
     * @param {Object} data
     * @param {String} data.listId
     * @returns {Promise<ApiResponse|ApiErrorResponse>}
     */
    async getPatchlistPatches(data)
    {
        if (!data || !data.listId) return this.error("INVALID_DATA", "missing listId");
        const url = new URL("/api/patchlists/patches/" + encodeURIComponent(data.listId), "https://dev.cables.gl");
        try
        {
            const response = await fetch(url);
            if (!response.ok) return this.error("PATCHLIST_FAILED", "could not load patchlist " + data.listId + ": " + response.status);
            const json = await response.json();
            return this.success("OK", json.data || []);
        }
        catch (e)
        {
            return this.error("PATCHLIST_FAILED", "could not load patchlist " + data.listId + ": " + e.message);
        }
    }

    getRecentPatches()
    {
        const recents = settings.getRecentProjects();
        const result = [];
        for (let i = 0; i < recents.length; i++)
        {
            const recentProject = recents[i];
            let screenShot = recentProject.screenshot;
            if (!screenShot)
            {
                screenShot = projectsUtil.getScreenShotFileName(recentProject, "png");
                if (!fs.existsSync(screenShot)) screenShot = path.join(cables.getUiDistPath(), "/img/placeholder_dark.png");
            }
            result[i] = recentProject;
            result[i].thumbnail = screenShot;
        }
        return this.success("OK", result, true);
    }

    async opCreate(data)
    {
        let opName = data.opname;
        const currentUser = settings.getCurrentUser();
        const opDocDefaults = {
            "layout": data.layout,
            "libs": data.libs,
            "coreLibs": data.coreLibs
        };
        let target = projectsUtil.getOpTargetDir(opName);
        if (target.error === projectsUtil.TARGET_ERROR_SAVE_PATCH)
        {
            const saved = await this._saveNewProjectFile(projectsUtil.getNewProjectName());
            if (!saved) return this.error("CANCELLED", null, "info");
            target = projectsUtil.getOpTargetDir(opName);
        }
        if (target.error) return this.error(target.text, { "msg": target.text }, "warn");
        const license = settings.getUserSetting("opLicense", "MIT");
        const result = opsUtil.createOp(opName, currentUser, data.code, opDocDefaults, data.attachments, target.dir, license);
        filesUtil.registerOpChangeListeners([opName]);
        projectsUtil.invalidateProjectCaches();

        return this.success("OK", result, true);
    }

    opUpdate(data)
    {
        let opName = data.opname;
        if (opsUtil.isOpId(data.opname)) opName = opsUtil.getOpNameById(data.opname);
        if (opsUtil.opExists(opName, true) && !opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        const currentUser = settings.getCurrentUser();
        const result = opsUtil.updateOp(currentUser, opName, data.update, { "formatCode": data.formatCode });
        return this.success("OK", { "data": result }, true);
    }

    opSaveLayout(data)
    {
        const layout = data.layout;
        const opName = opsUtil.getOpNameById(data.opname) || layout.name;
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        return this.success("OK", opsUtil.saveLayout(opName, layout), true);
    }

    opSetSummary(data)
    {
        const opName = opsUtil.getOpNameById(data.opId);
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        if (opName)
        {
            const opDoc = opsUtil.setSummary(opName, data.summary);
            if (opDoc)
            {
                return this.success("OK", opDoc, true);
            }
            else
            {
                return this.error("UNKNOWN_OP", null, "error");
            }
        }
        else
        {
            return this.error("UNKNOWN_OP", null, "error");
        }
    }

    async opClone(data)
    {
        const newName = data.name;
        const oldName = opsUtil.getOpNameById(data.opname) || data.opname;
        const currentUser = settings.getCurrentUser();
        let target = projectsUtil.getOpTargetDir(newName, oldName);
        if (target.error === projectsUtil.TARGET_ERROR_SAVE_PATCH)
        {
            const saved = await this._saveNewProjectFile(projectsUtil.getNewProjectName());
            if (!saved) return this.error("CANCELLED", null, "info");
            target = projectsUtil.getOpTargetDir(newName, oldName);
        }
        if (target.error) return this.error(target.text, { "msg": target.text }, "warn");
        const cloned = opsUtil.cloneOp(oldName, newName, currentUser, target.dir);
        projectsUtil.invalidateProjectCaches();
        return this.success("OK", cloned, true);
    }

    /**
     *
     * @param {Object} data
     * @param {String} data.oldId oldId
     * @param {String} data.newName newName
     * @returns
     */
    async opRename(data)
    {
        projectsUtil.invalidateProjectCaches();

        const oldId = data.oldId;
        const newName = data.newName;
        const oldName = opsUtil.getOpNameById(oldId);

        // an explicit target when moving an op, everything else follows the namespace
        let targetDir = data.opTargetDir;
        let needsSave = false;
        if (!targetDir)
        {
            const target = projectsUtil.getOpTargetDir(newName, oldName, true);
            needsSave = target.error === projectsUtil.TARGET_ERROR_SAVE_PATCH;
            if (target.error && !needsSave) return this.error(target.text, { "msg": target.text }, "warn");
            targetDir = target.dir;
        }

        const currentUser = settings.getCurrentUser();
        const currentProject = settings.getCurrentProject();
        let opNamespace = opsUtil.getNamespace(newName);

        const opDocs = doc.getOpDocs(false, false);
        const renameResults = this._getFullRenameResponse(opDocs, newName, oldName, currentUser, currentProject, opsUtil.isPrivateOp(newName), true, targetDir);
        if (!oldName)
        {
            renameResults.problems.push("No name for source op given.");
        }

        const result = renameResults;
        result.title = "rename - " + oldName + " - " + newName;
        result.objName = newName;
        result.oldName = oldName;
        result.opId = oldId;
        result.opname = oldName;
        result.opNamespace = opNamespace;
        result.newopname = newName;
        result.shortname = opsUtil.getOpShortName(newName);
        result.oldShortName = opsUtil.getOpShortName(oldName);
        const versions = opsUtil.getOpVersionNumbers(oldName, opDocs);
        result.otherVersions = versions.length > 1 ? versions.filter((v) => { return v.name !== oldName; }) : [];
        result.renamePossible = renameResults.problems.length === 0;

        if (Object.keys(renameResults.problems).length > 0)
        {
            result.problems = Object.values(renameResults.problems);
            return this.error("PROBLEMS", result, "info");
        }

        // only ask to save the patch when the rename is possible
        if (needsSave)
        {
            const saved = await this._saveNewProjectFile(projectsUtil.getNewProjectName());
            if (!saved) return this.error("CANCELLED", null, "info");
            const target = projectsUtil.getOpTargetDir(newName, oldName, true);
            if (target.error) return this.error(target.text, { "msg": target.text }, "warn");
            targetDir = target.dir;
        }

        const start = Date.now();

        result.user = currentUser;
        result.showresult = true;

        filesUtil.unregisterOpChangeListeners([oldName]);
        let renameSuccess = false;
        if (opsUtil.isUserOp(newName))
        {
            renameSuccess = opsUtil.renameToUserOp(oldName, newName, currentUser, null, targetDir);
        }
        else if (opsUtil.isTeamOp(newName))
        {
            renameSuccess = opsUtil.renameToTeamOp(oldName, newName, currentUser, null, targetDir);
        }
        else if (opsUtil.isExtensionOp(newName))
        {
            renameSuccess = opsUtil.renameToExtensionOp(oldName, newName, currentUser, null, targetDir);
        }
        else if (opsUtil.isPatchOp(newName))
        {
            renameSuccess = opsUtil.renameToPatchOp(oldName, newName, currentUser, true, false, null, targetDir);
        }
        else
        {
            renameSuccess = opsUtil.renameToCoreOp(oldName, newName, currentUser, null, targetDir);
        }

        projectsUtil.invalidateProjectCaches();

        if (!renameSuccess)
        {
            filesUtil.registerOpChangeListeners([oldName]);
            return this.error("ERROR", 500);
        }
        else
        {
            filesUtil.registerOpChangeListeners([newName]);
            this._log.verbose("*" + currentUser.username + " finished after " + Math.round((Date.now() - start) / 1000) + " seconds ");
            return this.success("OK", result);
        }
    }

    /**
     *
     * @param {Object} data
     * @param {String} data.opId
     * @returns {ApiResponse<OpDoc>}
     */
    opDelete(data)
    {
        const opName = opsUtil.getOpNameById(data.opId);
        const opDocs = doc.getDocForOp(opName);
        doc.markOpDeletedInHistory(opName);
        opsUtil.deleteOp(opName);
        return this.success("OP_DELETED", opDocs);
    }

    async _installOpDependencies(opName)
    {
        const results = [];
        if (opName)
        {
            const targetDir = opsUtil.getOpAbsolutePath(opName);
            const opPackages = opsUtil.getOpNpmPackages(opName);
            if (opPackages.length === 0)
            {
                const nodeModulesDir = path.join(targetDir, "node_modules");
                if (fs.existsSync(nodeModulesDir)) fs.rmSync(nodeModulesDir, { "recursive": true });
                results.push({
                    "stdout": "nothing to install",
                    "packages": []
                });
                return this.success("EMPTY", results, false);
            }
            else
            {
                const npmResults = await electronApp.installPackages(targetDir, opPackages, opName);
                if (npmResults.stderr)
                {
                    return this.error("NPM_ERROR", npmResults, "error");
                }
                else
                {
                    return this.success("OK", npmResults);
                }
            }
        }
        else
        {
            results.push({
                "stdout": "nothing to install",
                "packages": []
            });
            return this.success("EMPTY", results, false);
        }
    }

    async installProjectDependencies()
    {
        const currentProject = settings.getCurrentProject();
        if (!currentProject)
        {
            return this.error("UNSAVED_PROJECT", [{
                "stdout": "please save your project first",
                "packages": []
            }]);
        }

        const results = [];
        let projectPackages = {};
        const opDocsByName = {};
        const coreOpDocs = doc.getOpDocs();
        const projectOpDocs = projectsUtil.getOpDocsInProjectDirs(currentProject);
        coreOpDocs.forEach((opDoc) => { opDocsByName[opDoc.name] = opDoc; });
        projectOpDocs.forEach((opDoc) => { opDocsByName[opDoc.name] = opDoc; });
        currentProject.ops.forEach((op) =>
        {
            const opName = opsUtil.getOpNameById(op.opId);
            if (opName)
            {
                const opPackages = opsUtil.getOpNpmPackages(opName, opDocsByName[opName]);
                if (opPackages.length > 0)
                {
                    const targetDir = opsUtil.getOpAbsolutePath(opName);
                    if (!projectPackages.hasOwnProperty(targetDir)) projectPackages[targetDir] = [];
                    projectPackages[targetDir] = {
                        "opName": opName,
                        "packages": opPackages
                    };
                }
            }
        });
        if (Object.keys(projectPackages).length === 0)
        {
            results.push({
                "stdout": "nothing to install",
                "packages": []
            });
            return this.success("EMPTY", results, false);
        }
        else
        {
            const allNpmInstalls = [];
            for (let targetDir in projectPackages)
            {
                const opData = projectPackages[targetDir];
                allNpmInstalls.push(electronApp.installPackages(targetDir, opData.packages, opData.opName));
            }

            const npmResults = await Promise.all(allNpmInstalls);
            if (npmResults.some((result) => { return result.error; }))
            {
                return this.error("NPM_ERROR", npmResults, "error");
            }
            else
            {
                return this.success("OK", npmResults);
            }
        }
    }

    async addOpPackage(data)
    {
        const currentProjectDir = settings.getCurrentProjectDir();
        const targetDir = data.targetDir || currentProjectDir;
        const npmResults = await electronApp.addOpPackage(targetDir, data.package);
        return this.success("OK", npmResults);
    }

    async openDir(options = {})
    {
        await shell.openPath(options.dir || app.getPath("home"));
        return this.success("OK", {}, true);
    }

    /**
     *
     * @param {Object} options
     * @param {String} options.opName
     * @returns {Promise<ApiResponse>}
     */
    async openOpDir(options)
    {
        const opName = options.opName;
        if (!opName) return;
        const opDir = opsUtil.getOpAbsoluteFileName(opName);
        if (opDir)
        {
            shell.showItemInFolder(opDir);
            return this.success("OK", {}, true);
        }
    }

    async openProjectDir()
    {
        const projectFile = settings.getCurrentProjectFile();
        if (projectFile)
        {
            shell.showItemInFolder(projectFile);
            return this.success("OK", {});
        }
    }

    async openFileManager(data)
    {
        let assetPath = helper.fileURLToPath(data.url, true);
        if (fs.existsSync(assetPath))
        {
            const stats = fs.statSync(assetPath);
            if (stats.isDirectory())
            {
                shell.openPath(assetPath);
                return this.success("OK", {});
            }
            else
            {
                shell.showItemInFolder(assetPath);
                return this.success("OK", {});
            }
        }
        else
        {
            shell.openPath(cables.getAssetPath());
            return this.success("OK", {});
        }
    }

    async selectFile(data)
    {
        if (data)
        {
            let pickedFile = null;
            let filters = [{
                "name": "All Files",
                "extensions": ["*"]
            }];
            if (data.filter)
            {
                if (Array.isArray(data.filter))
                {
                    filters.unshift({
                        "name": "Filtered",
                        "extensions": data.filter
                    });
                }
                else
                {
                    filters.unshift({
                        "name": data.filter.charAt(0).toUpperCase() + data.filter.slice(1),
                        "extensions": filesUtil.FILETYPES[data.filter] || ["*"]
                    });
                }

            }
            if (data.url)
            {
                let assetUrl = helper.fileURLToPath(data.url, true);
                pickedFile = await electronApp.pickFileDialog(assetUrl, false, filters);
            }
            else
            {
                let file = data.dir;
                pickedFile = await electronApp.pickFileDialog(file, false, filters);
            }
            const assetPath = cables.getAssetPath();
            if (pickedFile) pickedFile = pickedFile.replace(assetPath, "./");
            let pickedFileUrl = pickedFile;
            if (pickedFile && !pickedFile.startsWith("./")) pickedFileUrl = helper.pathToFileURL(pickedFile);
            return this.success("OK", pickedFileUrl, true);
        }
        else
        {
            return this.error("NO_FILE_SELECTED", null, "info");
        }
    }

    async selectDir(data)
    {
        const pickedFileUrl = await electronApp.pickDirDialog(data.dir);
        return this.success("OK", pickedFileUrl, true);
    }

    checkNumAssetPatches()
    {
        return this.success("OK", {
            "assets": [],
            "countPatches": 0,
            "countOps": 0
        }, true);
    }

    async saveProjectAs(data)
    {
        let suggestedName = data.name;
        if (suggestedName) suggestedName = suggestedName.toLowerCase();
        const currentProjectDir = settings.getCurrentProjectDir();
        if (currentProjectDir) suggestedName = path.join(currentProjectDir, suggestedName);
        const projectFile = await electronApp.saveProjectFileDialog(suggestedName);
        if (!projectFile)
        {
            return this.error("no project dir chosen", null, "info");
        }

        let collaborators = [];
        let usersReadOnly = [];

        const currentUser = settings.getCurrentUser();
        const origProject = settings.getCurrentProject() || projectsUtil.generateNewProject(currentUser);
        origProject._id = helper.generateRandomId();
        origProject.name = path.basename(projectFile, "." + projectsUtil.CABLES_PROJECT_FILE_EXTENSION);
        origProject.summary = origProject.summary || {};
        origProject.summary.title = origProject.name;
        origProject.userId = currentUser._id;
        origProject.cachedUsername = currentUser.username;
        origProject.created = new Date();
        origProject.cloneOf = origProject._id;
        origProject.updated = new Date();
        origProject.users = collaborators;
        origProject.usersReadOnly = usersReadOnly;
        origProject.visibility = "private";
        origProject.shortId = helper.generateShortId(origProject._id, Date.now());
        let patch = {};
        if (data.dataB64) patch.dataB64 = data.dataB64;
        projectsUtil.writeProjectToFile(projectFile, origProject, patch);
        this.loadProject(projectFile);
        electronApp.setDocumentEdited(false);
        return this.success("OK", origProject, true);
    }

    async gotoPatch(data)
    {
        let project = null;
        let projectFile = null;
        if (data && data.id)
        {
            projectFile = settings.getRecentProjectFile(data.id);
            if (projectFile) project = settings.getProjectFromFile(projectFile);
        }
        if (project && projectFile)
        {
            electronApp.openPatch(projectFile, false);
            return this.success("OK", true, true);
        }
        else
        {
            const file = await electronApp.pickProjectFileDialog();
            return this.success("OK", { "projectFile": file });
        }
    }

    updateFile(data)
    {
        this._log.info("file edit...");
        if (!data || !data.fileName)
        {
            return this.error("UNKNOWN_FILE");
        }

        const newPath = helper.fileURLToPath(data.fileName, true);
        if (!fs.existsSync(newPath)) mkdirp.sync(newPath);
        try
        {
            if (fs.existsSync(newPath))
            {
                this._log.info("delete old file ", newPath);
                fs.unlinkSync(newPath);
            }
        }
        catch (e) { }

        this._log.info("edit file", newPath);

        fs.writeFileSync(newPath, data.content);
        return this.success("OK", { "filename": newPath }, true);
    }

    /**
     *
     * @param {Object} data
     * @param {String} data.opName
     * @returns {ApiResponse<import("cables-shared-client").OpDirInfo[]>}
     */
    getProjectOpDirs(data)
    {
        const opName = data.opName;
        let selectedDir = "";
        if (opName) selectedDir = opsUtil.getOpAbsolutePath(opName);
        const currentProject = settings.getCurrentProject();
        const dirInfos = projectsUtil.getOpDirs(currentProject, true).filter((dirInfo) => { return !(cables.isPackaged() && dirInfo.type === "dev"); });

        const opDirs = {};
        if (currentProject && currentProject.ops)
        {
            currentProject.ops.forEach((op) =>
            {
                const projectOpName = opsUtil.getOpNameById(op.opId);
                const opPath = opsUtil.getOpAbsolutePath(projectOpName);
                if (opPath)
                {
                    if (!opDirs.hasOwnProperty(opPath)) opDirs[opPath] = 0;
                    opDirs[opPath]++;
                }
            });
        }

        let hasSelected = false;
        dirInfos.forEach((dirInfo) =>
        {
            const dirPrefix = path.join(dirInfo.dir, path.sep);
            if (!hasSelected && selectedDir && path.join(selectedDir, path.sep).startsWith(dirPrefix))
            {
                dirInfo.selected = true;
                hasSelected = true;
            }

            if (dirInfo.opNames)
            {
                dirInfo.opIds = {};
                dirInfo.opNames.forEach((dirOpName) => { dirInfo.opIds[dirOpName] = opsUtil.getOpIdByObjName(dirOpName); });
            }

            if (!dirInfo.hasOwnProperty("numUsedOps")) dirInfo.numUsedOps = 0;
            for (const opDir in opDirs)
            {
                if (path.join(opDir, path.sep).startsWith(dirPrefix))
                {
                    dirInfo.numUsedOps++;
                }
            }
        });

        return this.success("OK", dirInfos);
    }

    async addOpDir()
    {
        const opDir = await electronApp.pickOpDirDialog();
        const response = [];
        if (opDir && fs.existsSync(opDir))
        {
            try
            {
                let hasOps = false;
                const namespaceDirs = [];
                const files = fs.readdirSync(opDir, { "withFileTypes": true });
                for (let i = 0; i < files.length; i++) {
                    const entry = files[i];
                    if (!entry.isDirectory()) continue;
                    const opJsFile = path.join(opDir, entry.name, entry.name + ".js");
                    if (fs.existsSync(opJsFile)) {
                        hasOps = true;
                    }
                    else if (entry.name.startsWith(opsUtil.PREFIX_OPS)) {
                        namespaceDirs.push(path.join(opDir, entry.name));
                    }
                }

                let newDirs = namespaceDirs.sort();
                if (hasOps || newDirs.length === 0) newDirs.unshift(opDir);
                newDirs.reverse().forEach((dir) => {
                    settings.addOpDir(dir, true);
                });

                const currentProject = settings.getCurrentProject();
                const opDirs = projectsUtil.getProjectOpDirs(currentProject);
                opDirs.forEach((dir) =>
                {
                    response.push({
                        "path": dir,
                        "new": newDirs.includes(dir)
                    });
                });
            }
            catch (e)
            {
                return this.error(e.message, null, "warn");
            }
        }

        return this.success("OK", response);
    }

    async removeOpDir(dirName)
    {
        let currentProject = settings.getCurrentProject();
        if (dirName)
        {
            const oldDocs = projectsUtil.getOpDocsInProjectDirs(currentProject);
            settings.removeOpDir(path.resolve(dirName));
            const newDocs = projectsUtil.getOpDocsInProjectDirs(currentProject);
            const removedDocs = [];
            oldDocs.forEach((oldDoc) =>
            {
                if (!oldDoc.id) return;
                const stillExists = newDocs.some((newDoc) => { return newDoc.id === oldDoc.id; });
                if (!stillExists) removedDocs.push(oldDoc);
            });

            const readableDocs = doc.makeReadable(removedDocs);
            readableDocs.forEach((readableDoc) =>
            {
                readableDoc.hidden = true;
                this._removedOpDocs.push(readableDoc);
            });
        }
        return this.success("OK", projectsUtil.getProjectOpDirs(currentProject));
    }

    async removeUserOpDirs()
    {
        const currentProject = settings.getCurrentProject();
        const oldDocs = projectsUtil.getOpDocsInProjectDirs(currentProject);
        settings.removeUserOpDirs();
        const newDocs = projectsUtil.getOpDocsInProjectDirs(currentProject);
        const removedDocs = [];
        oldDocs.forEach((oldDoc) =>
        {
            if (!oldDoc.id) return;
            const stillExists = newDocs.some((newDoc) => { return newDoc.id === oldDoc.id; });
            if (!stillExists) removedDocs.push(oldDoc);
        });

        const readableDocs = doc.makeReadable(removedDocs);
        readableDocs.forEach((readableDoc) =>
        {
            readableDoc.hidden = true;
            this._removedOpDocs.push(readableDoc);
        });
        return this.success("OK", projectsUtil.getProjectOpDirs(currentProject));
    }

    saveOpDirOrder(order)
    {
        settings.reorderOpDirs(order);
        let currentProject = settings.getCurrentProject();
        return this.success("OK", projectsUtil.getProjectOpDirs(currentProject));
    }

    setProjectName(options)
    {
        const oldFile = settings.getCurrentProjectFile();
        let project = settings.getCurrentProject();
        // patch title is always the filename in electron, renaming is done by renaming the file
        project.name = path.basename(oldFile, "." + projectsUtil.CABLES_PROJECT_FILE_EXTENSION);
        project.summary = project.summary || {};
        project.summary.title = project.name;
        const summary = projectsUtil.getSummary(settings.getCurrentProject());
        electronApp.updateTitle();
        return this.success("OK", {
            "name": project.name,
            "summary": summary
        });
    }

    cycleFullscreen()
    {
        electronApp.cycleFullscreen();
    }

    collectAssets()
    {
        const currentProject = settings.getCurrentProject();
        const assetPorts = projectsUtil.getProjectAssetPorts(currentProject, true);

        const oldNew = {};
        let projectAssetPath = cables.getAssetPath();
        projectAssetPath = path.join(projectAssetPath, "assets");
        if (!fs.existsSync(projectAssetPath)) mkdirp.sync(projectAssetPath);
        assetPorts.forEach((assetPort) =>
        {
            const portValue = assetPort.value;
            let oldFile = helper.fileURLToPath(portValue, true);
            if (!helper.isLocalAssetPath(oldFile) && !oldNew.hasOwnProperty(portValue) && fs.existsSync(oldFile))
            {
                const baseName = path.basename(oldFile);
                const newName = projectsUtil.findNewAssetFilename(projectAssetPath, baseName);
                const newLocation = path.join(projectAssetPath, newName);
                fs.copyFileSync(oldFile, newLocation);
                // cant use path.join here since we need to keep the ./
                oldNew[assetPort.value] = projectsUtil.getAssetPathUrl(currentProject._id) + newName;
            }
        });
        return this.success("OK", oldNew);
    }

    collectOps()
    {
        const currentProject = settings.getCurrentProject();
        const movedOps = {};
        const allOpNames = [];
        if (currentProject && currentProject.ops)
        {
            currentProject.ops.forEach((op) =>
            {
                const opName = opsUtil.getOpNameById(op.opId);
                allOpNames.push(opName);
                if (!movedOps.hasOwnProperty(opName))
                {
                    const opPath = opsUtil.getOpAbsolutePath(opName);
                    if (!opPath.startsWith(cables.getOpsPath()))
                    {
                        const targetPath = opsUtil.getOpTargetDir(opName, true);
                        const newOpLocation = path.join(cables.getProjectOpsPath(true), targetPath);
                        if (opPath !== newOpLocation)
                        {
                            fs.cpSync(opPath, newOpLocation, { "recursive": true });
                            movedOps[opName] = newOpLocation;
                        }
                    }
                }
            });
        }
        filesUtil.registerOpChangeListeners(allOpNames, true);
        return this.success("OK", movedOps);
    }

    loadProject(projectFile, newProject = null, rebuildCache = true)
    {
        // duplicate ids depend on the op dirs of the project, find them again
        doc.opProblems = [];
        let project = newProject;
        if (projectFile)
        {
            project = settings.getProjectFromFile(projectFile);
            if (project)
            {
                settings.setProject(projectFile, project);
                if (rebuildCache) projectsUtil.invalidateProjectCaches();
                try
                {
                    // add ops in project dirs to lookup
                    projectsUtil.getOpDocsInProjectDirs(project, false, false, true);
                }
                catch (e)
                {
                    const err = new Error(e.message);
                    err.name = "OpDirsError";
                    err.dir = e.dir;
                    throw err;
                }
                filesUtil.registerAssetChangeListeners(project, true);
                if (project.ops)
                {
                    const opNames = [];
                    project.ops.forEach((op) =>
                    {
                        const opName = opsUtil.getOpNameById(op.opId);
                        if (opName)
                        {
                            opNames.push(opName);
                        }
                    });
                    filesUtil.registerOpChangeListeners(opNames);
                }
            }
        }
        else
        {
            settings.setProject(null, null);
            projectsUtil.getOpDocsInProjectDirs(project);
        }
        electronApp.updateTitle();
    }

    saveOpDependency(options)
    {
        this.opAttachmentSave(options);
    }

    async getOpDependency(data)
    {
        const opName = opsUtil.getOpNameById(data.opname) || data.opname;
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        const depName = data.name;
        const content = opsUtil.getOpDependencyCode(opName, depName);
        return this.success("OK", { "content": content });
    }

    async addOpDependency(options)
    {
        let opName = options.opName;
        if (opsUtil.isOpId(opName)) opName = opsUtil.getOpNameById(opName);
        if (!options.opName || !options.type) return this.error("INVALID_DATA");
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");

        const dep = this._getOpDepFromRequest({ "body": options });
        const added = opsUtil.addOpDependency(opName, dep);
        if (added)
        {
            this._log.info("added dependency!", opName, dep.src);
            doc.updateOpDocs(opName);
            return await this._installOpDependencies(opName);
        }
        else
        {
            return this.error("FAILED_TO_ADD_DEPENDENCY");
        }
    }

    async removeOpDependency(options)
    {
        if (!options.opName || !options.type) return this.error("INVALID_DATA");
        let opName = options.opName;
        if (opsUtil.isOpId(opName)) opName = opsUtil.getOpNameById(opName);
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        const opDocFile = opsUtil.getOpAbsoluteJsonFilename(opName);
        if (fs.existsSync(opDocFile))
        {
            let opDoc = jsonfile.readFileSync(opDocFile);
            if (opDoc)
            {
                const newDeps = [];
                const deps = opDoc.dependencies || [];
                deps.forEach((dep) =>
                {
                    if (dep.src !== options.src) newDeps.push(dep);
                });
                opDoc.dependencies = newDeps;
                const libPath = path.join(opsUtil.getOpAbsolutePath(opName), options.src);
                if (fs.existsSync(libPath)) fs.unlinkSync(libPath);
                if (opDoc.dependencies) storageUtil.writeOpJsonFileSync(opDocFile, opDoc);
                doc.updateOpDocs(opName);
                await this._installOpDependencies(opName);
                return this.success("OK");
            }
            else
            {
                return this.error("Could not find op: " + opName);
            }
        }
        else
        {
            return this.error("Could not find op: " + opName);
        }
    }

    async createFile(data)
    {
        let file = data.name;
        let pickedFileUrl = await electronApp.saveFileDialog(file);
        if (pickedFileUrl)
        {
            fs.writeFileSync(pickedFileUrl, "");
            return this.success("OK", pickedFileUrl, true);
        }
        else
        {
            return this.success("NO_DIR_CHOSEN", null, true);
        }
    }

    async exportPatch()
    {
        const service = new PatchExportElectron();
        try
        {
            const result = await service.doExport(settings.getCurrentProject());
            return this.success("OK", result);
        }
        catch (e)
        {
            if (e.msg === "CANCELLED") return this.error("CANCELLED", null, "info");
            return this.error(e.msg || "ERROR", { "log": e.log || [] });
        }
    }

    async exportBuildablePatch()
    {
        const service = new PatchExportElectron({ "buildable": true });
        try
        {
            const result = await service.doExport(settings.getCurrentProject());
            return this.success("OK", result);
        }
        catch (e)
        {
            if (e.msg === "CANCELLED") return this.error("CANCELLED", null, "info");
            return this.error(e.msg || "ERROR", { "log": e.log || [] });
        }
    }

    async exportPatchHtml()
    {
        const service = new HtmlExportElectron();
        try
        {
            const result = await service.doExport(settings.getCurrentProject());
            return this.success("OK", result);
        }
        catch (e)
        {
            if (e.msg === "CANCELLED") return this.error("CANCELLED", null, "info");
            return this.error(e.msg || "ERROR", { "log": e.log || [] });
        }
    }

    async exportOgraf()
    {
        const service = new OgrafExportElectron();
        try
        {
            const result = await service.doExport(settings.getCurrentProject());
            return this.success("OK", result);
        }
        catch (e)
        {
            return this.error(e.msg || "ERROR", { "log": e.log || [] });
        }
    }

    /**
     * @param {Object} [data]
     * @param {String} [data.projectId] patch on the server to save to, a new patch is created without it
     * @param {String} [data.server] cables server url, default the configured communityUrl
     * @param {Object} [data.settings] patch settings to set after saving: description, tags (comma separated), licence, visibility
     * @param {String[]} [data.excludeOpIds] ids of ops to leave out of the uploaded patch, links to them are removed too
     * @param {Object[]} [data.ops] ops to upload instead of the ones of the saved patch
     */
    async uploadPatchToServer(data = {})
    {
        const apiKey = settings.getUserSetting("apiKey", "");
        if (!apiKey) return this.error("NO_APIKEY", "no cables.gl api key set in preferences");

        const project = settings.getCurrentProject();
        if (!project) return this.error("NO_PROJECT", "no patch loaded");

        const excludeOpIds = data.excludeOpIds || [];
        const ops = [];
        const projectOps = data.ops || project.ops || [];
        for (let i = 0; i < projectOps.length; i++)
        {
            if (excludeOpIds.includes(projectOps[i].id)) continue;
            const projectOp = { ...projectOps[i] };
            if (projectOp.portsOut)
            {
                projectOp.portsOut = projectOp.portsOut.map((port) =>
                {
                    if (!port.links) return port;
                    return { ...port, "links": port.links.filter((link) => { return !excludeOpIds.includes(link.objIn) && !excludeOpIds.includes(link.objOut); }) };
                });
            }
            ops.push(projectOp);
        }

        const localOps = [];
        for (let i = 0; i < ops.length; i++)
        {
            const opName = opsUtil.getOpNameById(ops[i].opId) || ops[i].objName;
            if (opsUtil.isLocalOp(opName) && !localOps.includes(opName)) localOps.push(opName);
        }
        if (localOps.length > 0) return this.error("LOCAL_OPS", { "localOps": localOps });

        const communityUrl = data.server || cables.getCommunityUrl();
        const headers = { "x-apikey": apiKey, "content-type": "application/json" };

        try
        {
            let projectId = data.projectId;
            if (!projectId)
            {
                const created = await this._cablesApiRequest(new URL("/api/project", communityUrl), "POST", headers, { "name": project.name });
                if (created.error) return created;
                projectId = created.shortId || created._id;
                if (!projectId) return this.error("UPLOAD_FAILED", "server did not return a patch id");
            }

            const patchData = zlib.deflateSync(JSON.stringify({ "ops": ops, "ui": project.ui }));
            const saved = await this._cablesApiRequest(new URL("/api/project/" + projectId, communityUrl), "PUT", headers, { "dataB64": patchData.toString("base64") });
            if (saved.error) return saved;

            if (data.settings && Object.keys(data.settings).length > 0)
            {
                const savedSettings = await this._cablesApiRequest(new URL("/api/patch/settings/" + projectId, communityUrl), "PUT", headers, { "data": data.settings });
                if (savedSettings.error) return savedSettings;
            }

            return this.success("OK", {
                "projectId": projectId,
                "created": !data.projectId,
                "url": new URL("/edit/" + projectId, communityUrl).href
            });
        }
        catch (e)
        {
            let msg = e.message;
            if (e.cause) msg += " (" + (e.cause.code || e.cause.message) + ")";
            return this.error("UPLOAD_FAILED", msg + ", server " + (data.server || cables.getCommunityUrl()));
        }
    }

    /**
     * @param {Object} data
     * @param {String} data.opName full name of the op
     * @param {String} data.message what changed
     * @param {String} [data.type] e.g. bugfix, improvement, feature
     */
    addOpChangelog(data)
    {
        if (!data.opName || !opsUtil.getOpIdByObjName(data.opName)) return this.error("UNKNOWN_OP", data.opName);
        if (!data.message) return this.error("NO_MESSAGE", "changelog message is empty");

        opsUtil.addOpChangelog(settings.getCurrentUser().username, data.opName, { "message": data.message, "type": data.type });
        doc.updateOpDocs(data.opName);
        return this.success("OK", { "opName": data.opName });
    }

    /**
     * @param {Object} data
     * @param {String} data.msg message text, always sent to the info channel
     * @param {String} [data.server] cables server url, default the configured communityUrl
     */
    async sendDiscordMessage(data = {})
    {
        const apiKey = settings.getUserSetting("apiKey", "");
        if (!apiKey) return this.error("NO_APIKEY", "no cables.gl api key set in preferences");
        if (!data.msg) return this.error("MISSING_PARAMS", "msg is needed");

        const communityUrl = data.server || cables.getCommunityUrl();
        const headers = { "x-apikey": apiKey, "content-type": "application/json" };

        try
        {
            const sent = await this._cablesApiRequest(new URL("/api/webhooks/discord", communityUrl), "POST", headers, { "channel": "info", "msg": data.msg });
            if (sent.error) return sent;
            return this.success("OK", sent.data);
        }
        catch (e)
        {
            let msg = e.message;
            if (e.cause) msg += " (" + (e.cause.code || e.cause.message) + ")";
            return this.error("DISCORD_FAILED", msg + ", server " + communityUrl);
        }
    }

    /**
     * @param {Object} data
     * @param {String} data.listId patchlist on the server
     * @param {String} data.projectId patch on the server to add to the list
     * @param {String} [data.server] cables server url, default the configured communityUrl
     */
    async addPatchToPatchList(data = {})
    {
        const apiKey = settings.getUserSetting("apiKey", "");
        if (!apiKey) return this.error("NO_APIKEY", "no cables.gl api key set in preferences");
        if (!data.listId || !data.projectId) return this.error("MISSING_PARAMS", "listId and projectId are needed");

        const communityUrl = data.server || cables.getCommunityUrl();
        const headers = { "x-apikey": apiKey, "content-type": "application/json" };
        const url = new URL("/api/patchlists/" + encodeURIComponent(data.listId) + "/projects/" + encodeURIComponent(data.projectId), communityUrl);

        try
        {
            const added = await this._cablesApiRequest(url, "POST", headers, {});
            if (added.error) return added;
            return this.success("OK", { "listId": data.listId, "projectId": data.projectId, "url": new URL("/patchlist/" + data.listId, communityUrl).href });
        }
        catch (e)
        {
            let msg = e.message;
            if (e.cause) msg += " (" + (e.cause.code || e.cause.message) + ")";
            return this.error("PATCHLIST_ADD_FAILED", msg + ", server " + communityUrl);
        }
    }

    /**
     * @param {Object} data
     * @param {String} data.projectId patch on the server to upload the files to
     * @param {String[]} data.files file names in the current patch directory
     * @param {String} [data.server] cables server url, default the configured communityUrl
     * @param {String} [data.assetServer] url the server's assets are served from, default the configured communitySandboxUrl
     */
    async uploadPatchAssetsToServer(data = {})
    {
        const apiKey = settings.getUserSetting("apiKey", "");
        if (!apiKey) return this.error("NO_APIKEY", "no cables.gl api key set in preferences");
        if (!data.projectId || !data.files || !data.files.length) return this.error("MISSING_PARAMS", "projectId and files are needed");

        const assetDir = cables.getAssetPath();
        const communityUrl = data.server || cables.getCommunityUrl();
        const headers = { "x-apikey": apiKey, "content-type": "application/json" };
        const assetServer = data.assetServer || cables.getCommunitySandboxUrl();
        const url = new URL("/api/project/" + encodeURIComponent(data.projectId) + "/file", communityUrl);
        const uploaded = [];

        let project = null;
        try
        {
            project = await this._cablesApiRequest(new URL("/api/project/" + encodeURIComponent(data.projectId), communityUrl), "GET", headers);
        }
        catch (e)
        {
            return this.error("UPLOAD_FAILED", "could not get patch " + data.projectId + ": " + e.message);
        }
        if (project.error) return project;
        const projectLongId = (project.data || project)._id;
        if (!projectLongId) return this.error("UPLOAD_FAILED", "server did not return the id of patch " + data.projectId);

        for (let i = 0; i < data.files.length; i++)
        {
            const filename = path.basename(data.files[i]);
            const filePath = path.join(assetDir, filename);
            if (!fs.existsSync(filePath)) return this.error("FILE_NOT_FOUND", filePath);

            try
            {
                const base64 = fs.readFileSync(filePath).toString("base64");
                // eslint-disable-next-line no-await-in-loop
                const result = await this._cablesApiRequest(url, "POST", headers, { "filename": filename, "base64": base64 });
                if (result.error) return result;
                const savedName = result.filename || filename;
                uploaded.push({ "filename": savedName, "url": new URL("/assets/" + projectLongId + "/" + savedName, assetServer).href });
            }
            catch (e)
            {
                let msg = e.message;
                if (e.cause) msg += " (" + (e.cause.code || e.cause.message) + ")";
                return this.error("UPLOAD_FAILED", filename + ": " + msg + ", server " + communityUrl);
            }
        }
        return this.success("OK", { "projectId": data.projectId, "files": uploaded });
    }

    async _cablesApiRequest(url, method, headers, body)
    {
        const response = await fetch(url, { "method": method, "headers": headers, "body": JSON.stringify(body) });

        let json = null;
        try
        {
            json = await response.json();
        }
        catch (e)
        {
            return this.error("UPLOAD_FAILED", method + " " + url.pathname + ": server answered " + response.status + " " + response.statusText);
        }

        let details = "";
        if (json.data && json.data.errors) details = " " + json.data.errors.join(" ");
        if (!response.ok || json.error) return this.error("UPLOAD_FAILED", method + " " + url.pathname + ": " + (json.msg || json.message || response.status) + details);
        return json;
    }

    async uploadFileToOp(params)
    {
        const fileName = params.filename;
        const opId = params.opId;
        const dataUrl = params.fileStr;

        const opName = opsUtil.getOpNameById(opId);

        if (fileName && opId && dataUrl && opName)
        {
            const buffer = Buffer.from(dataUrl.split(",")[1], "base64");

            const newFileName = opsUtil.addOpDependencyFile(opName, fileName, buffer);
            if (newFileName)
            {
                this._log.info("added op file!", opName, newFileName);
                doc.updateOpDocs(opName);
                return this.success("OK", { "filename": newFileName }, true);
            }
            else
            {
                return this.error("FAILED_TO_ADD_DEPENDENCY");
            }
        }
        else
        {
            return this.error("ERROR", {
                "fileName": fileName,
                "opId": opId,
                "opName": opName
            });
        }
    }

    errorReport(report)
    {
        try
        {
            const communityUrl = cables.getCommunityUrl();
            if (cables.sendErrorReports() && communityUrl)
            {
                try
                {
                    const errorReportSend = net.request({
                        "url": path.join(communityUrl, "/api/errorReport"),
                        "method": "POST"
                    });
                    delete report.url;
                    delete report.file;
                    if (report.log)
                    {
                        report.log.forEach((log) =>
                        {
                            if (log.errorStack)
                            {
                                log.errorStack.forEach((stack) =>
                                {
                                    if (stack.fileName)
                                    {
                                        stack.fileName = path.basename(stack.fileName);
                                    }
                                    if (stack.source)
                                    {
                                        delete stack.source;
                                    }
                                });
                            }
                        });
                    }
                    report.username = "electron";
                    errorReportSend.setHeader("Content-Type", "application/json");
                    errorReportSend.write(JSON.stringify(report), "utf-8");
                    errorReportSend.end();
                }
                catch (e)
                {
                    this._log.debug("failed to send error report", e);
                }
            }
        }
        catch (e)
        {
            this._log.info("failed to parse error report", e);
        }
        this.success("OK");
    }

    async addOpCredits(data)
    {

        const opName = opsUtil.getOpNameById(data.opId);
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        const opCredit = data.credit;
        if (opCredit)
        {
            const currentUser = settings.getCurrentUser();
            opsUtil.addOpCredit(currentUser, opName, opCredit);
            const opDocs = doc.getOpDocsFromFile(opName);
            this.success("OK", opDocs);
        }
        else
        {
            this.error("No credit-data provided.", 400);
        }
    }

    async removeOpCredit(data)
    {
        const opName = opsUtil.getOpNameById(data.opId);
        if (!opName || !opsUtil.opExists(opName, true)) return this.error("Op does not exist");
        if (!opsUtil.opJsonValid(opName)) return this.error("Op has invalid json", { "opName": opName }, "error");
        const opCredit = data.credit;
        if (opCredit)
        {
            opsUtil.removeOpCredit(opName, opCredit);
            const opCredits = doc.getOpDocsFromFile(opName);
            this.success("OK", opCredits);
        }
        else
        {
            this.error("No credit-data provided.");
        }
    }

    async rebuildOpCache()
    {
        const rebuildOpDocCache = promisify(electronApp.rebuildOpDocCache).bind(electronApp);
        const docs = await rebuildOpDocCache();
        return this.success("OK", docs);
    }

    /**
     *
     * @param {String} msg
     * @param {any} [data]
     * @param {Boolean} [raw]
     * @returns {ApiResponse}
     */
    success(msg, data = null, raw = false)
    {
        if (raw)
        {
            if (data && typeof data === "object") data.success = true;
            return data;
        }
        else
        {
            return {
                "success": true,
                "msg": msg,
                "code": 200,
                "data": data || {}
            };
        }
    }

    /**
     *
     * @param {String} msg
     * @param {any} [data]
     * @param {String} [level]
     * @returns {ApiErrorResponse}
     */
    error(msg, data = null, level = "warn")
    {
        const error = {
            "error": true,
            "msg": msg,
            "level": level
        };
        if (data) error.data = data;
        return error;
    }

    _getFullRenameResponse(opDocs, newName, oldName, currentUser, project = null, ignoreVersionGap = false, fromRename = false, targetDir = null)
    {
        let opNamespace = opsUtil.getNamespace(newName, true);
        let oldOpNamespace = opsUtil.getNamespace(oldName, true);

        let availableNamespaces = [];

        if (project)
        {
            // no namespaces of ops that are shipped with the app
            const teamDir = path.join(path.resolve(cables.getBundledTeamOpsPath()), path.sep);
            const extDir = path.join(path.resolve(cables.getExtensionOpsPath()), path.sep);
            const projectOpDocs = projectsUtil.getOpDocsInProjectDirs(project).filter((opDoc) =>
            {
                const opDir = opsUtil.getOpSourceDir(opDoc.name);
                if (!opDir) return true;
                const absoluteOpDir = path.join(path.resolve(opDir), path.sep);
                if (cables.isPackaged() && absoluteOpDir.startsWith(teamDir)) return false;
                return !absoluteOpDir.startsWith(extDir);
            });
            availableNamespaces = projectOpDocs.map((opDoc) => { return opsUtil.getNamespace(opDoc.name, true); });
        }

        availableNamespaces = availableNamespaces.map((availableNamespace) => { return availableNamespace.endsWith(".") ? availableNamespace : availableNamespace + "."; });
        availableNamespaces = helper.uniqueArray(availableNamespaces);
        availableNamespaces = availableNamespaces.sort((a, b) => { return a.localeCompare(b); });
        if (opNamespace && !availableNamespaces.includes(opNamespace)) availableNamespaces.unshift(opNamespace);
        if (oldOpNamespace && !availableNamespaces.includes(oldOpNamespace)) availableNamespaces.unshift(oldOpNamespace);

        availableNamespaces = availableNamespaces.filter((availableNamespace) => { return availableNamespace.startsWith(opsUtil.PREFIX_OPS); });

        let suggestedNamespaces = availableNamespaces.map((suggestedNamespace) => { return opsUtil.getNamespace(suggestedNamespace, true); });

        // every namespace that has an op dir to create ops in, not only the top level
        const dirNamespaces = [];
        projectsUtil.getOpDirs(project).forEach((dirInfo) =>
        {
            if (!dirInfo.namespace) return;
            if (cables.isPackaged() && dirInfo.type === "dev") return;
            dirNamespaces.push(dirInfo.namespace + ".");
        });
        suggestedNamespaces = suggestedNamespaces.concat(dirNamespaces);
        suggestedNamespaces = suggestedNamespaces.filter((suggestedNamespace) => { return !opsUtil.isPatchOp(suggestedNamespace) && !opsUtil.isLocalOp(suggestedNamespace); });
        suggestedNamespaces = helper.uniqueArray(suggestedNamespaces).sort((a, b) => { return a.localeCompare(b); });
        suggestedNamespaces.unshift(opsUtil.PREFIX_LOCAL_OPS);
        suggestedNamespaces.unshift("Your namespaces..");

        const result = {
            "namespaces": suggestedNamespaces,
            "problems": [],
            "consequences": [],
            "action": fromRename ? "Rename" : "Create"
        };

        if (!newName)
        {
            result.problems.push("No name for new op given.");
            return result;
        }

        const hints = {};
        if (!targetDir)
        {
            const target = projectsUtil.getOpTargetDir(newName, oldName, fromRename);
            if (target.error === projectsUtil.TARGET_ERROR_SAVE_PATCH) hints.target_dir = target.text;
            else if (target.error) result.problems.push(target.text);
            targetDir = target.dir;
        }
        if (targetDir) hints.target_dir = (fromRename ? "Op will be in " : "New op will be created in:<br/> ") + targetDir;
        const problems = opsUtil.getOpRenameProblems(newName, oldName, currentUser, [], null, null, [], true, targetDir);
        const consequences = opsUtil.getOpRenameConsequences(newName, oldName, targetDir);

        const newNamespace = opsUtil.getNamespace(newName);
        const existingNamespace = opsUtil.namespaceExists(newNamespace, opDocs);
        if (!existingNamespace && !dirNamespaces.includes(newNamespace) && !opsUtil.isPatchOp(newNamespace))
        {
            hints.new_namespace = "New op will create a new namespace " + newNamespace;
        }

        let newOpDocs = opDocs;
        if (!opsUtil.isCoreOp(newName)) newOpDocs = doc.getCollectionOpDocs(newName, currentUser);

        const nextOpName = opsUtil.getNextVersionOpName(newName, newOpDocs);
        const nextShort = opsUtil.getOpShortName(nextOpName);
        let nextVersion = null;
        let suggestVersion = false;

        if (problems.target_exists)
        {
            suggestVersion = true;
        }

        if (!ignoreVersionGap)
        {
            const wantedVersion = opsUtil.getVersionFromOpName(newName);
            const currentHighest = opsUtil.getHighestVersionNumber(newName, newOpDocs);

            const versionTolerance = currentHighest ? 1 : 2;
            if ((wantedVersion - versionTolerance) > currentHighest)
            {
                hints.version_gap = "Gap in version numbers!";
                suggestVersion = true;
            }
        }

        if (problems.illegal_ops)
        {
            suggestVersion = false;
        }

        if (suggestVersion)
        {
            const text = "Try creating a new version <a class='button-small versionSuggestion' data-short-name='" + nextShort + "' data-next-name='" + nextOpName + "'>" + nextOpName + "</a>";
            nextVersion = {
                "fullName": nextOpName,
                "namespace": opsUtil.getNamespace(nextOpName),
                "shortName": nextShort
            };
            if (problems.target_exists)
            {
                problems.version_suggestion = text;
            }
            else
            {
                hints.version_suggestion = text;
            }
        }

        result.problems = result.problems.concat(Object.values(problems));
        result.hints = Object.values(hints);
        result.consequences = Object.values(consequences);
        if (nextVersion) result.nextVersion = nextVersion;
        return result;
    }

    _getOpDepFromRequest(req)
    {
        const validTypes = ["commonjs", "module", "npm", "op"];
        const data = req.body;
        const dep = {};
        if (data.src) dep.src = data.src.trim();
        if (data.type && validTypes.includes(data.type.trim())) dep.type = data.type.trim();
        if (data.export && dep.type === "module") dep.export = data.export.trim();
        return dep;
    }
}

export default new ElectronApi();
