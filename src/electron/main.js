import { app, BrowserWindow, dialog, Menu, shell, clipboard, nativeTheme, nativeImage, screen } from "electron";
import path from "path";
import localShortcut from "electron-localshortcut";
import fs from "fs";
import os from "os";
import { fileURLToPath } from "url";
import jsonfile from "jsonfile";
import { TalkerAPI } from "cables-shared-client";
import electronEndpoint from "./electron_endpoint.js";
import electronApi from "./electron_api.js";
import logger from "../utils/logger.js";
import settings from "./electron_settings.js";
import doc from "../utils/doc_util.js";
import projectsUtil from "../utils/projects_util.js";
import filesUtil from "../utils/files_util.js";
import helper from "../utils/helper_util.js";
// this needs to be imported like this to not have to asarUnpack the entire nodejs world - sm,25.07.2024
import Npm from "../../node_modules/npm/lib/npm.js";
import opsUtil from "../utils/ops_util.js";
import cables from "../cables.js";
import electronDev from "./electron_dev.js";

app.commandLine.appendSwitch("disable-http-cache", "true");
if (!app.commandLine.hasSwitch("dont-force-dgpu")) app.commandLine.appendSwitch("force_high_performance_gpu", "true");
if (app.commandLine.hasSwitch("force-igpu"))
{
    logger.warn("forcing use of internal GPU, this might be slow!");
    app.commandLine.appendSwitch("force_low_power_gpu", "true");
}
app.commandLine.appendSwitch("lang", "EN");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("no-user-gesture-required", "true");
app.commandLine.appendSwitch("disable-hid-blocklist", "true");
app.commandLine.appendSwitch("enable-web-bluetooth");
app.commandLine.appendSwitch("enable-blink-features", "CanvasDrawElement");
if (!app.isPackaged) app.commandLine.appendSwitch("unsafely-disable-devtools-self-xss-warnings");
if (!app.isPackaged && !app.commandLine.hasSwitch("remote-debugging-port")) app.commandLine.appendSwitch("remote-debugging-port", String(cables.getConfig().remoteDebugPort || 9222));
app.disableDomainBlockingFor3DAPIs();

logger.info("--- starting");

class ElectronApp
{

    #log = logger;
    #selectedSerialPort = null;
    #listSerialPortsOnly = false;
    #lastDialogDir = null;
    #lastDialogProjectDir = null;

    #defaultWindowBounds = {
        "width": 1920,
        "height": 1080
    };

    constructor()
    {
        this.appName = "name" in app ? app.name : app.getName();
        this.appIcon = nativeImage.createFromPath(fileURLToPath(new URL("../../resources/build/cables.png", import.meta.url)));

        let _cliHelpText = "\n";
        _cliHelpText += "Options:\n";
        _cliHelpText += "  --help                                 Show this help.\n";
        _cliHelpText += "  --fullscreen                           Open in fullscreen mode.\n";
        _cliHelpText += "  --maximize-renderer                    Switch renderer to fullscreen on start (ESC to exit).\n";
        _cliHelpText += "  --force-igpu                           Force using integrated GPU when there are multiple GPUs available.\n";
        _cliHelpText += "  --dont-force-dgpu                      DO NOT force using discrete GPU when there are multiple GPUs available.\n";
        _cliHelpText += "  --patch=<path to .cables-file>         Open patch from .cables file on startup.\n";
        _cliHelpText += "  --no-patch                             Start with an empty patch, even if 'open last saved patch' is enabled in preferences.\n";
        _cliHelpText += "  --screen=<name|\"external\"|number|x,y>  Open app on display by name, first external display, specified display number or xy-offset";
        _cliHelpText += "\n";

        if (app.commandLine.hasSwitch("help") || app.commandLine.hasSwitch("usage"))
        {
            console.log(_cliHelpText);
            process.exit(0);
        }

        let openFullscreen = settings.getUserSetting("openfullscreen", false);
        if (!openFullscreen && app.commandLine.hasSwitch("fullscreen")) openFullscreen = true;
        this._openFullscreen = openFullscreen;

        let maximizeRenderer = settings.getUserSetting("maximizerenderer", false);
        if (!maximizeRenderer && app.commandLine.hasSwitch("maximize-renderer")) maximizeRenderer = true;
        this._maximizeRenderer = maximizeRenderer;

        this._screenSettings = null;
        if (app.commandLine.hasSwitch("screen")) this._screenSettings = app.commandLine.getSwitchValue("screen");

        this.presentationMode = this._maximizeRenderer || this._openFullscreen;

        this._commandLinePatch = null;
        if (app.commandLine.hasSwitch("patch"))
        {
            this._commandLinePatch = path.resolve(app.commandLine.getSwitchValue("patch"));
            if (!this._commandLinePatch || !fs.existsSync(this._commandLinePatch))
            {
                console.error("COULD NOT FIND PATCHFILE AT", this._commandLinePatch);
                process.exit(1);
            }
        }

        this._noPatch = app.commandLine.hasSwitch("no-patch");

        this.editorWindow = null;

        settings.set("uiLoadStart", this.#log.loadStart, true);
        this.#log.logStartup("started electron");
        // performance.now() counts from the start of the process, includes starting electron and loading all modules
        this.#log.info("startup timings: logger loaded after", Math.round(this.#log.loadStart), "ms, main process ready after", Math.round(performance.now()), "ms");

        process.on("uncaughtException", (error) =>
        {
            this._handleError(this.appName + " encountered an error", error);
        });

        process.on("unhandledRejection", (error) =>
        {
            this._handleError(this.appName + " encountered an error", error);
        });

        const initialDevToolsOpen = (event, win) =>
        {
            if (settings.getOpenDevTools())
            {
                win.webContents.once("dom-ready", this._toggleDevTools.bind(this));
            }
            app.off("browser-window-created", initialDevToolsOpen);
        };
        app.on("browser-window-created", initialDevToolsOpen);

        nativeTheme.themeSource = "dark";
    }

    init()
    {
        const displays = screen.getAllDisplays();
        this._displaySetupId = "";
        if (displays)
        {
            displays.forEach((display, index) =>
            {
                if (index > 0) this._displaySetupId += ":";
                this._displaySetupId += display.id + "@";
                if (display.size && display.size.width)
                {
                    this._displaySetupId += display.size.width;
                }
                else
                {
                    this._displaySetupId += "unknown";
                }
                this._displaySetupId += "/";
                if (display.size && display.size.height)
                {
                    this._displaySetupId += display.size.height;
                }
                else
                {
                    this._displaySetupId += "unknown";
                }
            });
        }
        this._createWindow();
        this._createMenu();
        this._loadNpm();
    }

    _loadNpm(cb = null)
    {
        try
        {
            this._npm = new Npm({
                "argv": [
                    "--no-save",
                    "--no-package-lock",
                    "--legacy-peer-deps",
                    "--no-progress",
                    "--no-color",
                    "--yes",
                    "--no-fund",
                    "--no-audit"
                ],
                "excludeNpmCwd": true
            });
            this._npm.load().then(() =>
            {
                this.#log.info("loaded npm", this._npm.version);
            });
        }
        catch (e)
        {
            this.#log.error("failed to load npm", e);
        }
    }

    async installPackages(targetDir, packageNames, opName = null)
    {
        if (!targetDir || !packageNames || packageNames.length === 0) return {
            "stdout": "nothing to install",
            "packages": []
        };

        if (!this._hasMissingNpmPackages(targetDir, packageNames))
        {
            const installed = {
                "stdout": "already installed",
                "packages": [],
                "targetDir": targetDir
            };
            if (opName) installed.opName = opName;
            return installed;
        }

        const result = await this._installNpmPackages(packageNames, targetDir, opName);
        if (opName) result.opName = opName;

        if (fs.existsSync(path.join(targetDir, "package.json"))) fs.rmSync(path.join(targetDir, "package.json"));
        if (fs.existsSync(path.join(targetDir, "package-lock.json"))) fs.rmSync(path.join(targetDir, "package-lock.json"));
        return result;
    }

    /**
     * @param {String} targetDir
     * @param {String[]} packageNames
     * @returns {Boolean}
     */
    _hasMissingNpmPackages(targetDir, packageNames)
    {
        return packageNames.some((packageName) =>
        {
            // urls, git repos and local paths can not be checked, always install these
            if (packageName.includes(":") || packageName.startsWith(".") || packageName.startsWith("/")) return true;
            const versionIndex = packageName.indexOf("@", 1);
            const name = versionIndex > 0 ? packageName.substring(0, versionIndex) : packageName;
            const version = versionIndex > 0 ? packageName.substring(versionIndex + 1) : null;
            const packageJson = path.join(targetDir, "node_modules", name, "package.json");
            if (!fs.existsSync(packageJson)) return true;
            // exact versions have to match, ranges and tags are fine with any installed version
            if (version && /^\d+\.\d+\.\d+$/.test(version))
            {
                try
                {
                    return jsonfile.readFileSync(packageJson).version !== version;
                }
                catch (e)
                {
                    return true;
                }
            }
            return false;
        });
    }

    async addOpPackage(targetDir, opPackageLocation)
    {
        if (!targetDir || !opPackageLocation) return {
            "stdout": "nothing to install",
            "packages": []
        };

        const dirName = path.join(os.tmpdir(), "cables-oppackage-");
        const tmpDir = fs.mkdtempSync(dirName);

        const result = await this._installNpmPackages([opPackageLocation], tmpDir);

        const nodeModulesDir = path.join(tmpDir, "node_modules");
        if (fs.existsSync(nodeModulesDir))
        {
            const importedDocs = doc.getOpDocsInDir(nodeModulesDir);
            Object.keys(importedDocs).forEach((opDocFile) =>
            {
                const opDoc = importedDocs[opDocFile];
                const opName = opDoc.name;
                const sourceDir = path.join(nodeModulesDir, path.dirname(opDocFile));
                let opTargetDir = path.join(targetDir, opsUtil.getOpTargetDir(opName, true));
                fs.cpSync(sourceDir, opTargetDir, { "recursive": true });
                result.packages.push(opName);
            });
            fs.rmSync(tmpDir, { "recursive": true });
        }
        return result;
    }

    async _installNpmPackages(packageNames, targetDir, opName = null)
    {
        this._npm.config.localPrefix = targetDir;
        let result = {
            "stdout": "",
            "stderr": "",
            "packages": packageNames,
            "targetDir": targetDir
        };

        // packaged ops have node_modules installed already
        if (cables.inPackage(targetDir)) return result;

        const oldConsole = console.log;
        const logToVariable = (level, ...args) =>
        {
            switch (level)
            {
            case "standard":
                args.forEach((arg) =>
                {
                    result.stdout += arg;
                });
                break;
            case "error":
                args.forEach((arg) =>
                {
                    result.error = true;
                    result.stderr += arg;
                });
                break;
            case "buffer":
            case "flush":
            default:
            }
        };
        process.on("output", logToVariable);
        console.log = (l) => { result.stdout += l; };
        this.#log.debug("installing", packageNames, "to", targetDir);
        try
        {
            await this._npm.exec("install", packageNames);
        }
        catch (e)
        {
            result.exception = String(e);
            result.error = true;
            result.stderr += e + e.stderr;
            if (e.script && e.script.includes("gyp")) result.nativeCompile = true;
        }
        process.off("output", logToVariable);
        console.log = oldConsole;
        if (result.exception && result.exception === "Error: command failed")
        {
            if (result.nativeCompile)
            {
                if (targetDir.includes(" "))
                {
                    result.stderr = "tried to compile native module <a href=\"https://github.com/nodejs/node-gyp/issues/65\" target=\"_blank\">with a space in the pathname</a>, try moving your op...";
                }
                else
                {
                    result.stderr = "failed to natively compile using node-gyp";
                    if (opName)
                    {
                        const onClick = "CABLES.CMD.ELECTRON.openOpDir('" + opName + "');";
                        const opDir = opsUtil.getOpSourceDir(opName);
                        result.stderr += ", try running `npm --prefix ./ install " + packageNames.join(" ") + "` manually <a onclick=\"" + onClick + "\">in the op dir</a>: `" + opDir + "`";
                    }
                }
            }
        }
        return result;
    }

    _createWindow()
    {
        let patchFile = null;
        if (this._commandLinePatch)
        {
            patchFile = this._commandLinePatch;
        }
        else if (this._initialPatchFile)
        {
            // opened by double-clicking a patch file
            if (fs.existsSync(this._initialPatchFile)) patchFile = this._initialPatchFile;
            this._initialPatchFile = null;
        }
        else if (!this._noPatch && settings.getUserSetting("openlastproject", false))
        {
            const projectFile = settings.getCurrentProjectFile();
            if (projectFile && fs.existsSync(projectFile)) patchFile = projectFile;
        }

        const defaultWindowOptions = {
            "width": 1920,
            "height": 1080,
            "backgroundColor": "#222",
            "icon": this.appIcon,
            "autoHideMenuBar": true,
            "fullscreen": this._openFullscreen,
            "webPreferences": {
                "defaultEncoding": "utf-8",
                "partition": settings.SESSION_PARTITION,
                "nodeIntegration": true,
                "nodeIntegrationInWorker": true,
                "nodeIntegrationInSubFrames": true,
                "contextIsolation": false,
                "sandbox": false,
                "webSecurity": false,
                "allowRunningInsecureContent": true,
                "plugins": true,
                "experimentalFeatures": true,
                "v8CacheOptions": "none",
                "backgroundThrottling": false,
                "autoplayPolicy": "no-user-gesture-required",
                "webviewTag": true
            }
        };

        let windowBounds = this.#defaultWindowBounds;
        if (settings.getUserSetting("storeWindowBounds", true))
        {
            const userWindowBounds = settings.getWindowBounds();
            if (userWindowBounds)
            {
                if (userWindowBounds.x && userWindowBounds.y && userWindowBounds.width && userWindowBounds.height)
                {
                    // migrate old stored bounds
                    userWindowBounds[this._displaySetupId] = {
                        "x": userWindowBounds.x,
                        "y": userWindowBounds.y,
                        "width": userWindowBounds.width,
                        "height": userWindowBounds.height
                    };
                    delete userWindowBounds.x;
                    delete userWindowBounds.y;
                    delete userWindowBounds.width;
                    delete userWindowBounds.height;
                }
                if (userWindowBounds[this._displaySetupId])
                {
                    windowBounds = userWindowBounds[this._displaySetupId];
                }
            }

        }

        let delayedFullscreen = false;
        if (this._screenSettings)
        {
            const requestedBounds = this._getScreenBoundsFromCommandLineSwitch();
            if (requestedBounds)
            {
                windowBounds = { ...windowBounds, ...requestedBounds };

                // fullscreen cannot be set during window creation on second display, needs to be done "later"
                delete defaultWindowOptions.fullscreen;
                delayedFullscreen = this._openFullscreen;
            }
        }

        this.editorWindow = new BrowserWindow(defaultWindowOptions);
        this.editorWindow.setFullScreenable(true);
        if (delayedFullscreen)
        {
            this.editorWindow.once("ready-to-show", () =>
            {
                this.editorWindow.setFullScreen(true);
            });
        }

        this.editorWindow.setBounds(windowBounds);

        this.#log.info("startup timings: window created after", Math.round(performance.now()), "ms");
        this.editorWindow.once("ready-to-show", () => { this.#log.info("startup timings: window ready to show after", Math.round(performance.now()), "ms"); });
        this.editorWindow.webContents.once("did-finish-load", () => { this.#log.info("startup timings: index.html loaded after", Math.round(performance.now()), "ms"); });

        const timeCaches = performance.now();
        this._initCaches(() =>
        {
            this.#log.info("startup timings: op caches took", Math.round(performance.now() - timeCaches), "ms, done after", Math.round(performance.now()), "ms");
            this._registerListeners();
            this._registerShortcuts();
            this.openPatch(patchFile, false).then(() =>
            {
                this.#log.logStartup("electron loaded");
            });
        });
    }

    async pickProjectFileDialog()
    {
        let title = "select patch";
        let properties = ["openFile"];
        return this._projectFileDialog(title, properties);
    }

    async pickFileDialog(filePath, asUrl = false, filter = [])
    {
        let title = "select file";
        let properties = ["openFile"];
        return this._fileDialog(title, filePath, asUrl, filter, properties);
    }

    async saveFileDialog(defaultPath, title = null, properties = [], filters = [])
    {
        title = title || "select directory";
        properties = properties || ["createDirectory"];
        return dialog.showSaveDialog(this.editorWindow, {
            "title": title,
            "defaultPath": this._getDialogDefaultPath(defaultPath),
            "properties": properties,
            "filters": filters
        }).then((result) =>
        {
            if (!result.canceled)
            {
                this._rememberDialogPath(result.filePath);
                return result.filePath;
            }
            else
            {
                return null;
            }
        });
    }

    async pickDirDialog(defaultPath = null)
    {
        let title = "select file";
        let properties = ["openDirectory", "createDirectory"];
        return this._dirDialog(title, properties, defaultPath);
    }

    async exportProjectFileDialog(exportName)
    {
        const extensions = [];
        extensions.push("zip");

        let title = "select directory";
        let properties = ["createDirectory"];
        return dialog.showSaveDialog(this.editorWindow, {
            "title": title,
            "defaultPath": this._getDialogDefaultPath(exportName),
            "properties": properties,
            "filters": [{
                "name": "cables project",
                "extensions": extensions
            }]
        }).then((result) =>
        {
            if (!result.canceled)
            {
                this._rememberDialogPath(result.filePath);
                return result.filePath;
            }
            else
            {
                return null;
            }
        });
    }

    async saveProjectFileDialog(defaultPath)
    {
        const extensions = [];
        extensions.push(projectsUtil.CABLES_PROJECT_FILE_EXTENSION);

        let title = "select patch";
        let properties = ["createDirectory"];
        return dialog.showSaveDialog(this.editorWindow, {
            "title": title,
            "properties": properties,
            "defaultPath": this._getDialogDefaultPath(defaultPath, false),
            "filters": [{
                "name": "cables project",
                "extensions": extensions
            }]
        }).then((result) =>
        {
            if (!result.canceled)
            {
                let patchFile = result.filePath;
                if (!patchFile.endsWith(projectsUtil.CABLES_PROJECT_FILE_EXTENSION))
                {
                    patchFile += "." + projectsUtil.CABLES_PROJECT_FILE_EXTENSION;
                }
                const currentProject = settings.getCurrentProject();
                if (currentProject)
                {
                    currentProject.name = path.basename(patchFile, "." + projectsUtil.CABLES_PROJECT_FILE_EXTENSION);
                    currentProject.summary = currentProject.summary || {};
                    currentProject.summary.title = currentProject.name;
                    projectsUtil.writeProjectToFile(patchFile, currentProject);
                }
                return patchFile;
            }
            else
            {
                return null;
            }
        });
    }

    async pickOpDirDialog()
    {
        const options = {
            "title": "select op directory",
            "properties": ["openDirectory", "createDirectory"]
        };
        // use last op dir, otherwise patch folder
        let dialogPath = this._getDialogDefaultPath(null, false);
        const lastOpDirParent = settings.getLastOpDirParent();
        if (lastOpDirParent) dialogPath = lastOpDirParent;
        if (dialogPath) options.defaultPath = dialogPath;
        return dialog.showOpenDialog(this.editorWindow, options).then((result) =>
        {
            if (!result.canceled)
            {
                settings.setLastOpDirParent(path.dirname(result.filePaths[0]));
                return result.filePaths[0];
            }
            else
            {
                return null;
            }
        });
    }

    _createMenu()
    {
        const isOsX = process.platform === "darwin";
        let devToolsAcc = "CmdOrCtrl+Shift+I";
        let inspectElementAcc = "CmdOrCtrl+Shift+C";
        let consoleAcc = "CmdOrCtrl+Shift+J";
        if (isOsX)
        {
            devToolsAcc = "CmdOrCtrl+Option+I";
            inspectElementAcc = "CmdOrCtrl+Option+C";
            consoleAcc = "CmdOrCtrl+Option+J";
        }
        const aboutMenu = [];
        aboutMenu.push({
            "label": "About Cables",
            "click": () => { this._showAbout(); }
        });
        aboutMenu.push({ "type": "separator" });
        if (isOsX)
        {
            aboutMenu.push({ "role": "services" });
            aboutMenu.push({ "type": "separator" });
            aboutMenu.push({
                "role": "hide",
                "label": "Hide Cables"
            });
            aboutMenu.push({ "role": "hideOthers" });
            aboutMenu.push({ "role": "unhide" });
            aboutMenu.push({ "type": "separator" });
        }

        aboutMenu.push({
            "role": "quit",
            "label": "Quit",
            "accelerator": "CmdOrCtrl+Q",
            "click": () => { app.quit(); }
        });

        const menuTemplate = [
            {
                "role": "appMenu",
                "label": "Cables",
                "submenu": aboutMenu
            },
            {
                "label": "File",
                "submenu": [
                    {
                        "label": "New patch",
                        "accelerator": "CmdOrCtrl+N",
                        "click": () =>
                        {
                            this.openPatch();
                        }
                    },
                    {
                        "label": "Open patch",
                        "accelerator": "CmdOrCtrl+O",
                        "click": () =>
                        {
                            this.pickProjectFileDialog();
                        }
                    },
                    {
                        "label": "Open Recent",
                        "role": "recentdocuments",
                        "submenu": [
                            {
                                "label": "Clear Recent",
                                "role": "clearrecentdocuments"
                            }
                        ]
                    }
                ]
            },
            {
                "label": "Edit",
                "submenu": [
                    { "role": "undo" }, { "role": "redo" },
                    { "type": "separator" },
                    { "role": "cut" },
                    { "role": "copy" },
                    { "role": "paste" },
                    { "role": "selectAll" }

                ]
            },
            {
                "label": "Window",
                "submenu": [
                    {
                        "role": "minimize"
                    },
                    {
                        "role": "zoom",
                        "visible": isOsX
                    },
                    { "role": "togglefullscreen" },
                    {
                        "label": "Reset Size and Position",
                        "click": () =>
                        {
                            this._resetSizeAndPosition();
                        }
                    },
                    { "type": "separator" },
                    {
                        "label": "Zoom In",
                        "accelerator": "CmdOrCtrl+Plus",
                        "click": () =>
                        {
                            this._zoomIn();
                        }
                    },
                    {
                        "label": "Zoom Out",
                        "accelerator": "CmdOrCtrl+-",
                        "click": () =>
                        {
                            this._zoomOut();
                        }
                    },
                    {
                        "label": "Reset Zoom",
                        "accelerator": "CmdOrCtrl+0",
                        "click": () =>
                        {
                            this._resetZoom();
                        }
                    },
                    { "type": "separator" },
                    {
                        "label": "Developer Tools",
                        "accelerator": devToolsAcc,
                        "click": () =>
                        {
                            this._toggleDevTools();
                        }
                    },
                    {
                        "label": "Inspect Elements",
                        "accelerator": inspectElementAcc,
                        "click": () =>
                        {
                            this._inspectElements();
                        }
                    },
                    {
                        "label": "JavaScript Console",
                        "accelerator": consoleAcc,
                        "click": () =>
                        {
                            this._toggleDevTools();
                        }
                    },
                    {
                        "role": "close",
                        "visible": false
                    }
                ]
            }
        ];
        // prevent osx from showing currently running process as name (e.g. `npm`)
        if (process.platform == "darwin") menuTemplate.unshift({ "label": "" });
        let menu = Menu.buildFromTemplate(menuTemplate);

        Menu.setApplicationMenu(menu);
    }

    openFile(patchFile)
    {
        if (this.editorWindow)
        {
            this.openPatch(patchFile, true);
        }
        else
        {
            // opened by double-clicking and starting the app
            this._initialPatchFile = patchFile;
        }
    }

    /**
     *
     * @param {String} patchFile
     * @param {Boolean} [rebuildCache=true]
     */
    async openPatch(patchFile, rebuildCache = true)
    {
        const open = async () =>
        {
            try
            {
                electronApi.loadProject(patchFile, null, rebuildCache);

                this._resetZoom();
                // rebuilds the caches of all ops that changed on disk, needs to be done before the editor loads
                if (rebuildCache) doc.validateOpCaches(true);
                this.updateTitle();
                await this.editorWindow.loadFile("index.html");
            }
            catch (e)
            {
                this._unsavedContentLeave = false;
                let message = "Failed to load patch!";
                if (e.name === "OpDirsError") message = "Failed to load op directory!";
                this._handleError(message, e);
            }
        };

        if (this.isDocumentEdited())
        {
            const leave = this._unsavedContentDialog();
            if (leave)
            {
                await open();
            }
        }
        else
        {
            await open();
        }
    }

    /**
     *
     * @param {boolean} unsaved adds an unsaved indicator (*) to the end of the title
     */
    updateTitle(unsaved = false)
    {
        const buildInfo = settings.getBuildInfo();
        let title = "cables";

        if (buildInfo && buildInfo.api)
        {
            if (buildInfo.api.version)
            {
                title += " - " + buildInfo.api.version;
            }
            else if (!app.isPackaged)
            {
                title += " - local";
            }
        }

        const projectFile = settings.getCurrentProjectFile();
        if (projectFile)
        {
            title = title + " - " + path.basename(projectFile, "." + projectsUtil.CABLES_PROJECT_FILE_EXTENSION);
        }

        if (unsaved)
        {
            title += " *";
        }

        const project = settings.getCurrentProject();
        if (project)
        {
            this.sendTalkerMessage(TalkerAPI.CMD_UI_UPDATE_PATCH_NAME, { "name": project.name });
        }

        this.editorWindow.setTitle(title);
    }

    /**
     *
     * @param {String} [defaultPath]
     * @param {Boolean} [useLastDir=true]
     * @returns {String|undefined}
     */
    _getDialogDefaultPath(defaultPath = null, useLastDir = true)
    {
        const patchDir = settings.getCurrentProjectDir();

        if (defaultPath && path.isAbsolute(defaultPath))
        {
            if (fs.existsSync(defaultPath)) return defaultPath;
            if (fs.existsSync(path.dirname(defaultPath))) return defaultPath;
            defaultPath = path.basename(defaultPath);
        }
        else if (defaultPath && patchDir && fs.existsSync(path.join(patchDir, defaultPath)))
        {
            return path.join(patchDir, defaultPath);
        }

        let dir = patchDir;
        if (useLastDir && this.#lastDialogDir && this.#lastDialogProjectDir === patchDir && fs.existsSync(this.#lastDialogDir)) dir = this.#lastDialogDir;

        if (!dir) dir = settings.getLastProjectDir() || app.getPath("documents");
        if (!defaultPath) return dir;
        return path.join(dir, defaultPath);
    }

    /**
     *
     * @param {String} pickedPath
     * @param {Boolean} [isDir]
     */
    _rememberDialogPath(pickedPath, isDir = false)
    {
        if (!pickedPath) return;
        this.#lastDialogDir = isDir ? pickedPath : path.dirname(pickedPath);
        this.#lastDialogProjectDir = settings.getCurrentProjectDir();
    }

    _dirDialog(title, properties, defaultPath = null)
    {
        const options = {
            "title": title,
            "properties": properties
        };
        const dialogPath = this._getDialogDefaultPath(defaultPath);
        if (dialogPath) options.defaultPath = dialogPath;
        return dialog.showOpenDialog(this.editorWindow, options).then((result) =>
        {
            if (!result.canceled)
            {
                this._rememberDialogPath(result.filePaths[0], true);
                return result.filePaths[0];
            }
            else
            {
                return null;
            }
        });
    }

    _fileDialog(title, filePath = null, asUrl = false, filters = [], properties = null)
    {
        if (filters)
        {
            filters.forEach((filter, i) =>
            {
                filter.extensions.forEach((ext, j) =>
                {
                    if (ext.startsWith(".")) filters[i].extensions[j] = ext.replace(".", "");
                });
            });
        }
        const options = {
            "title": title,
            "properties": properties,
            "filters": filters || []
        };
        const dialogPath = this._getDialogDefaultPath(filePath);
        if (dialogPath) options.defaultPath = dialogPath;
        return dialog.showOpenDialog(this.editorWindow, options).then((result) =>
        {
            if (!result.canceled)
            {
                this._rememberDialogPath(result.filePaths[0]);
                if (!asUrl) return result.filePaths[0];
                return helper.pathToFileURL(result.filePaths[0]);
            }
            else
            {
                return null;
            }
        });
    }

    _projectFileDialog(title, properties)
    {
        const extensions = [];
        extensions.push(projectsUtil.CABLES_PROJECT_FILE_EXTENSION);

        return dialog.showOpenDialog(this.editorWindow, {
            "title": title,
            "properties": properties,
            "defaultPath": this._getDialogDefaultPath(null, false),
            "filters": [{
                "name": "cables project",
                "extensions": extensions
            }]
        }).then((result) =>
        {
            if (!result.canceled)
            {
                let projectFile = result.filePaths[0];
                this.openPatch(projectFile);
                return projectFile;
            }
            else
            {
                return null;
            }
        });
    }

    reload()
    {
        const projectFile = settings.getCurrentProjectFile();
        this.openPatch(projectFile, false).then(() => { this.#log.debug("reloaded", projectFile); });
    }

    quit()
    {
        app.quit();
    }

    setDocumentEdited(edited)
    {
        this.editorWindow.setDocumentEdited(edited);
        this._contentChanged = edited;
    }

    isDocumentEdited()
    {
        return this._contentChanged || this.editorWindow.isDocumentEdited();
    }

    cycleFullscreen()
    {
        if (this.editorWindow.isFullScreen())
        {
            this.editorWindow.setMenuBarVisibility(true);
            this.editorWindow.setFullScreen(false);
        }
        else
        {
            this.editorWindow.setMenuBarVisibility(false);
            this.editorWindow.setFullScreen(true);
        }
    }

    sendTalkerMessage(cmd, data)
    {
        this.editorWindow.webContents.send("talkerMessage", {
            "cmd": cmd,
            "data": data
        });
    }

    openFullscreen()
    {
        return this._openFullscreen;
    }

    maximizeRenderer()
    {
        return this._maximizeRenderer;
    }

    _registerShortcuts()
    {
        let devToolsAcc = "CmdOrCtrl+Shift+I";
        let inspectElementAcc = "CmdOrCtrl+Shift+C";
        if (process.platform === "darwin") devToolsAcc = "CmdOrCtrl+Option+I";

        // https://github.com/sindresorhus/electron-debug/blob/main/index.js
        localShortcut.register(this.editorWindow, inspectElementAcc, this._inspectElements.bind(this));
        localShortcut.register(this.editorWindow, devToolsAcc, this._toggleDevTools.bind(this));
        localShortcut.register(this.editorWindow, "F12", this._toggleDevTools.bind(this));
        localShortcut.register(this.editorWindow, "CommandOrControl+R", this._reloadWindow.bind(this));
        localShortcut.register(this.editorWindow, "F5", this._reloadWindow.bind(this));
        localShortcut.register(this.editorWindow, "CmdOrCtrl+O", this.pickProjectFileDialog.bind(this));
        localShortcut.register(this.editorWindow, "CmdOrCtrl+=", this._zoomIn.bind(this));
        localShortcut.register(this.editorWindow, "CmdOrCtrl+Plus", this._zoomIn.bind(this));
        localShortcut.register(this.editorWindow, "CmdOrCtrl+-", this._zoomOut.bind(this));
    }

    _toggleDevTools()
    {
        let currentWindow = BrowserWindow.getFocusedWindow();
        if (!currentWindow) currentWindow = this.editorWindow;

        if (currentWindow.webContents.isDevToolsOpened())
        {
            currentWindow.webContents.closeDevTools();
        }
        else
        {
            currentWindow.webContents.openDevTools({ "mode": "previous" });
        }
    }

    _inspectElements()
    {
        const inspect = () =>
        {
            this.editorWindow.devToolsWebContents.executeJavaScript("DevToolsAPI.enterInspectElementMode()");
        };

        if (this.editorWindow.webContents.isDevToolsOpened())
        {
            inspect();
        }
        else
        {
            this.editorWindow.webContents.once("devtools-opened", inspect);
            this.editorWindow.openDevTools();
        }
    }

    _reloadWindow()
    {
        this.editorWindow.webContents.reloadIgnoringCache();
    }

    _registerListeners()
    {
        doc.onOpProblem = (problem) =>
        {
            if (this.editorWindow) this.editorWindow.webContents.send("opProblem", problem);
        };

        app.on("browser-window-created", (e, win) =>
        {
            win.setMenuBarVisibility(false);
        });

        this.editorWindow.on("close", () =>
        {
            if (this._openFullscreen) return;
            if (settings.getUserSetting("storeWindowBounds", true))
            {
                const windowBounds = settings.getWindowBounds();
                windowBounds[this._displaySetupId] = this.editorWindow.getBounds();
                settings.setWindowBounds(windowBounds);
            }
        });

        // the ui only blocks unloading when it has unsaved changes, so always ask then
        this.editorWindow.webContents.on("will-prevent-unload", (event) =>
        {
            if (this._unsavedContentDialog()) event.preventDefault();
        });

        // a "leave" answer is only valid for the page that was unloaded, ask again after a reload
        this.editorWindow.webContents.on("did-finish-load", () =>
        {
            this._unsavedContentLeave = false;
        });

        this.editorWindow.webContents.on("will-navigate", (event, url) =>
        {
            if (url && url.startsWith("http"))
            {
                event.preventDefault();
                shell.openExternal(url);
            }
        });

        this.editorWindow.webContents.setWindowOpenHandler(({ url, frameName }) =>
        {
            if (url && url.startsWith("http"))
            {
                shell.openExternal(url);
                return { "action": "deny" };
            }

            const options = {
                "action": "allow"
            };

            if (frameName.startsWith("view#"))
            {
                const transparent = settings.getUserSetting("transparentpopout", false);
                if (transparent)
                {
                    options.overrideBrowserWindowOptions = {
                        "autoHideMenuBar": true,
                        "transparent": true,
                        "frame": false,
                        "hasShadow": false,
                        "backgroundColor": "#00000000",
                        "webPreferences": {
                            "partition": settings.SESSION_PARTITION,
                            "nodeIntegration": true,
                            "nodeIntegrationInSubFrames": true,
                            "contextIsolation": false,
                            "backgroundThrottling": false,
                            "autoplayPolicy": "no-user-gesture-required",
                            "webviewTag": true
                        }
                    };
                }
            }

            return options;
        });

        this.editorWindow.webContents.on("devtools-opened", (event, win) =>
        {
            settings.setOpenDevTools(true);
        });

        this.editorWindow.webContents.on("devtools-closed", (event, win) =>
        {
            settings.setOpenDevTools(false);
        });

        this.editorWindow.webContents.session.on("will-download", (event, item, webContents) =>
        {
            if (item)
            {
                const filename = item.getFilename();
                const savePath = path.join(settings.getDownloadPath(), filename);
                // Set the save path, making Electron not to prompt a save dialog.
                item.setSavePath(savePath);
                const fileUrl = helper.pathToFileURL(savePath);
                const cablesUrl = fileUrl.replace("file:", "cables:///openDir/");
                const link = "<a href=\"" + cablesUrl + "\" download>" + savePath + "</a>";
                this.sendTalkerMessage(TalkerAPI.CMD_UI_NOTIFY, { "msg": "File saved to " + link });
            }
        });

        this.editorWindow.webContents.session.setDevicePermissionHandler((details) =>
        {
            if (details.deviceType === "serial")
            {
                return true;
            }
            return false;
        });

        this.editorWindow.webContents.session.on("select-serial-port", (event, portList, webContents, callback) =>
        {
            webContents.send("getSerialPort", JSON.stringify(portList));
            event.preventDefault();

            if (this.#listSerialPortsOnly)
            {
                // request was only started to send the port list, do not select a port
                callback("");
                return;
            }

            const wanted = this.#selectedSerialPort;
            const selectedPort = wanted && portList.find((device) =>
            {
                // same device name
                if (wanted.portName && device.portName === wanted.portName)
                {
                    return true;
                }

                // same usb device, only if usb info was given
                if (!wanted.serialNumber)
                {
                    return false;
                }
                const sameSerialNumber = device.serialNumber === wanted.serialNumber;
                const sameVendor = device.vendorId === wanted.vendorId;
                const sameProduct = device.productId === wanted.productId;
                return sameSerialNumber && sameVendor && sameProduct;
            });
            if (!selectedPort)
            {
                callback("");
            }
            else
            {
                callback(selectedPort.portId);
            }
        });
    }

    _zoomIn()
    {
        let newZoom = this.editorWindow.webContents.getZoomFactor() + 0.2;
        this.editorWindow.webContents.setZoomFactor(newZoom);
        settings.setWindowZoomFactor(newZoom);
    }

    _zoomOut()
    {
        let newZoom = this.editorWindow.webContents.getZoomFactor() - 0.2;
        newZoom = Math.round(newZoom * 100) / 100;
        if (newZoom > 0)
        {
            this.editorWindow.webContents.setZoomFactor(newZoom);
            settings.setWindowZoomFactor(newZoom);
        }
    }

    _resetZoom()
    {
        this.editorWindow.webContents.setZoomFactor(1.0);
    }

    _resetSizeAndPosition()
    {
        if (this.editorWindow)
        {
            this.editorWindow.setBounds(this.#defaultWindowBounds);
            this.editorWindow.center();
        }
    }

    _initCaches(cb)
    {
        doc.addOpsToLookup([], true);
        const opDocsFile = cables.getOpDocsFile();
        if (fs.existsSync(cables.getOpDocsFile()))
        {
            jsonfile.readFile(opDocsFile).then((cachedOpDocs) =>
            {
                if (!cachedOpDocs || !cachedOpDocs.opDocs || cachedOpDocs.opDocs.length === 0)
                {
                    this.rebuildOpDocCache(cb);
                    return;
                }
                try
                {
                    // rebuild the caches of all ops that changed on disk since the last start
                    doc.setCachedOpDocs(cachedOpDocs);
                    doc.validateOpCaches(true);
                }
                catch (e)
                {
                    this.#log.logStartup("failed to update op caches!", e);
                    this.rebuildOpDocCache(cb);
                    return;
                }
                cb();
            }).catch((e) =>
            {
                this.#log.logStartup("failed to parse opdocs cache file!", e);
                this.rebuildOpDocCache(cb);
            });
        }
        else
        {
            this.rebuildOpDocCache(cb);
        }

    }

    rebuildOpDocCache(cb)
    {
        this.#log.logStartup("rebuilding op caches");
        const timeStart = performance.now();

        doc.rebuildOpCaches((docs) =>
        {
            this.#log.info("op cache timings: full rebuild of core and extensions", Math.round(performance.now() - timeStart), "ms");
            try
            {
                this.rebuildProjectCaches();
                if (cb) cb(null, docs);
            }
            catch (e)
            {
                if (cb) cb(e.message, docs);
            }
        }, ["core", "extensions"], true);
    }

    rebuildProjectCaches()
    {
        const currentProject = settings.getCurrentProject();
        let projectDocs = [];
        if (currentProject)
        {
            projectsUtil.invalidateProjectCaches();
            // add ops in project dirs to lookup and rebuild cache
            projectDocs = projectsUtil.getOpDocsInProjectDirs(currentProject, false, false, true);
            this.#log.info("updated cache with", projectDocs.length, "ops in project dirs");
        }
        return projectDocs;
    }

    _handleError(title, error)
    {
        this.#log.error(title, error);
        if (app.isReady())
        {
            const buttons = [
                "&Reload",
                "&New Patch",
                "&Quit",
                process.platform === "darwin" ? "Copy Error" : "Copy error"
            ];
            // op dirs are stored in the settings now, fixed dirs (patch, os, core) can not be removed
            if (error.dir && !settings.isFixedOpDir(error.dir)) buttons.push("Remove Op Directory");
            const buttonIndex = dialog.showMessageBoxSync({
                "type": "error",
                "buttons": buttons,
                "defaultId": 0,
                "noLink": true,
                "message": title,
                "detail": error.stack,
                "normalizeAccessKeys": true
            });
            if (buttonIndex === 0)
            {
                this.reload();
            }
            if (buttonIndex === 1)
            {
                this.openPatch(null);
            }
            if (buttonIndex === 2)
            {
                app.quit();
            }
            if (buttonIndex === 3)
            {
                clipboard.writeText(title + "\n" + error.stack);
            }
            if (buttonIndex === 4)
            {
                settings.removeOpDir(error.dir);
                this.reload();
            }
        }
        else
        {
            dialog.showErrorBox(title, (error.stack));
        }
    }

    _unsavedContentDialog()
    {
        if (this._unsavedContentLeave) return true;

        const isOsX = process.platform === "darwin";
        const dialogOptions = {
            "type": "question",
            "buttons": ["Leave", "Cancel"],
            "title": "Leave patch?",
            "message": "Changes you made may not be saved.",
            "defaultId": 0,
            "cancelId": 1
        };
        if (isOsX) dialogOptions.message = dialogOptions.title + "\n\n" + dialogOptions.message;

        const choice = dialog.showMessageBoxSync(this.editorWindow, dialogOptions);
        this._unsavedContentLeave = (choice === 0);
        return this._unsavedContentLeave;
    }

    _showAbout()
    {
        const options = {
            "icon": this.appIcon,
            "type": "info",
            "buttons": [],
            "message": "cables standalone"
        };

        const buildInfo = settings.getBuildInfo();
        if (buildInfo)
        {
            let versionText = "";
            if (buildInfo.api.git)
            {
                if (buildInfo.api.version)
                {
                    versionText += "version: " + buildInfo.api.version + "\n";
                }
                else
                {
                    versionText += "local build" + "\n\n";
                    if (buildInfo.api.git)
                    {
                        versionText += "branch: " + buildInfo.api.git.branch + "\n";
                        versionText += "message: " + buildInfo.api.git.message + "\n";
                    }
                }
                if (buildInfo.api.git.tag) versionText += "tag: " + buildInfo.api.git.tag + "\n";
            }
            if (buildInfo.api.platform)
            {
                versionText += "\nbuilt with:\n";
                if (buildInfo.api.platform.node) versionText += "node: " + buildInfo.api.platform.node + "\n";
                if (buildInfo.api.platform.npm) versionText += "npm: " + buildInfo.api.platform.npm;
            }
            if (process.versions)
            {
                versionText += "\n\nrunning in:\n";
                if (process.versions.electron) versionText += "electron: " + process.versions.electron + "\n";
                if (process.versions.chrome) versionText += "chrome: " + process.versions.chrome + "\n";
                if (process.versions.v8) versionText += "v8: " + process.versions.v8 + "\n";

                if (process.versions.node) versionText += "node: " + process.versions.node + "\n";
                if (buildInfo.api.platform.npm) versionText += "npm: " + buildInfo.api.platform.npm;
            }

            options.detail = versionText;
        }
        dialog.showMessageBox(options);
    }

    _getScreenBoundsFromCommandLineSwitch()
    {
        if (!this._screenSettings) return null;
        const parts = this._screenSettings.split(",");
        if (parts.length > 1)
        {
            // xy-bounds defined
            parts.length = 2;
            const bounds = {
                "x": parseInt(parts[0]),
                "y": parseInt(parts[1])
            };
            if (!helper.isNumeric(parts[0]) || !helper.isNumeric(parts[1]))
            {
                console.error("failed to parse window position from", parts.join(","), "keeping defaults");
            }
            else
            {
                console.info("setting window position to", bounds);
            }
            return bounds;
        }
        else
        {
            // screen number given
            const displays = screen.getAllDisplays();
            const screenId = parts[0];
            if (screenId)
            {

                /**
                 * @type {Display}
                 */
                let display = null;
                if (helper.isNumeric(screenId))
                {
                    display = displays[screenId];
                }
                else
                {
                    // try finding first external display, if requested
                    if (screenId === "external")
                    {
                        display = displays.find((d) => { return !d.internal; });
                    }
                    else
                    {
                        // try finding display by label
                        display = displays.find((d) => { return d.label && d.label.trim() === screenId.trim(); });
                    }
                }
                if (display)
                {
                    return {
                        "x": parseInt(display.bounds.x),
                        "y": parseInt(display.bounds.y)
                    };
                }
                else
                {
                    console.error("failed to find display", screenId, "keeping defaults");
                }
            }
            else
            {
                console.error("failed to find display", screenId, "keeping defaults");
            }
        }

        return null;
    }

    setSelectedSerialPort(port) {
        this.#selectedSerialPort = port;
    }

    async getSerialPorts()
    {
        if (!this.editorWindow) return;
        this.#listSerialPortsOnly = true;
        try
        {
            await this.editorWindow.webContents.executeJavaScript("navigator.serial.requestPort().then(() => { return true; }).catch(() => { return false; })", true);
        }
        finally
        {
            this.#listSerialPortsOnly = false;
        }
    }
}

Menu.setApplicationMenu(null);

// only one instance, a later start hands over to the running one ("second-instance") and ends before anything is set up
if (!app.requestSingleInstanceLock()) process.exit(0);

const electronApp = new ElectronApp();

app.on("second-instance", (event, argv, workingDirectory) =>
{
    const win = electronApp.editorWindow;
    if (win)
    {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
    }
    if (process.platform === "darwin") app.focus({ "steal": true });

    let patchFile = argv.find((arg) => { return arg.startsWith("--patch="); });
    if (patchFile) patchFile = patchFile.substring("--patch=".length);
    else patchFile = argv.find((arg) => { return arg.endsWith("." + projectsUtil.CABLES_PROJECT_FILE_EXTENSION); });
    if (patchFile)
    {
        patchFile = path.resolve(workingDirectory, patchFile);
        if (fs.existsSync(patchFile)) electronApp.openFile(patchFile);
    }
});

app.on("open-file", (e, p) =>
{
    if (p.endsWith("." + projectsUtil.CABLES_PROJECT_FILE_EXTENSION) && fs.existsSync(p))
    {
        electronApp.openFile(p);
    }
});

app.on("window-all-closed", () =>
{
    app.quit();
});
app.on("will-quit", (event) =>
{
    event.preventDefault();

    Promise.all([filesUtil.unregisterChangeListeners(), electronDev.close()]).then(() =>
    {
        app.exit(0);
    }).catch((e) =>
    {
        console.error("error during shutdown", e);
        app.exit(1);
    });
});

Menu.setApplicationMenu(null);
app.whenReady().then(() =>
{
    if (!app.isPackaged && app.dock) app.dock.setIcon(electronApp.appIcon);
    electronDev.init(electronApp);
    electronApp.init();
    electronApi.init();
    electronEndpoint.init();
    app.on("activate", () =>
    {
        if (BrowserWindow.getAllWindows().length === 0) electronApp.init();
    });
});

export default electronApp;
