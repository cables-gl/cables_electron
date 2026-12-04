import gulp from "gulp";
import fs from "fs";
import path from "path/posix";
import mkdirp from "mkdirp";
import webpack from "webpack";
import git from "git-last-commit";
import { execa } from "execa";
import electron from "electron";
import { fileURLToPath } from "url";
import jsonfile from "jsonfile";
import webpackElectronConfig from "./webpack.electron.config.js";
import helper from "./src/utils/buildhelper_util.js";
import logger from "./src/utils/buildlogger_util.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
let config = helper.rebuildCablesJson(__dirname, process.env.npm_config_apiconfig, "../gen/electron/");
let distConfig = helper.rebuildCablesJson(__dirname, "dist", "./dist/", "cables.json");

let analyze = false;
const isLiveBuild = config.env === "electron";
const minify = config.hasOwnProperty("minifyJs") ? config.minifyJs : false;

const watchers = [];
let electronProcess = null;
function _watch(done)
{
    const watchOptions = { "ignored": (file) =>
    {
        const basename = path.basename(file);
        return file.includes("/node_modules/") || basename.startsWith(".");
    } };
    const uiDist = path.join("./src", config.path.uiDist);
    watchers.push(gulp.watch(["src_client/**/*.js", "../shared/shared_constants.json", "../shared/client/**/*.js"], watchOptions, gulp.series(_uiBuildStarted, defaultSeries)));
    watchers.push(gulp.watch(["src/**/*.js", "../shared/api/**/*.js"], watchOptions, gulp.series(electronChanges)));
    // cables_ui writes buildinfo.json before every build
    watchers.push(gulp.watch([uiDist + "buildinfo.json"], watchOptions, _uiBuildStarted));
    watchers.push(gulp.watch([uiDist + "js/*.js", uiDist + "css/*.css", uiDist + "index.html", "dist/public/js/*.js"], { ...watchOptions, "delay": 1000 }, _reloadUi));
    done();
}

function _uiBuildStarted(done)
{
    if (electronProcess && electronProcess.connected) electronProcess.send({ "cmd": "uiBuildStarted" });
    done();
}

function electronChanges(done)
{
    logger.info("\x1b[33mRegistered changes that require a restart of electron! \x1b[0m");
    done();
}

function _reloadUi(done)
{
    if (electronProcess && electronProcess.connected)
    {
        logger.info("ui changed, reloading electron window");
        electronProcess.send({ "cmd": "reloadUi" });
    }
    done();
}

function _startElectron(args)
{
    // run electron directly, so we can send messages
    electronProcess = execa(electron, args, { "stdio": ["pipe", "inherit", "inherit", "ipc"] });
    electronProcess.then(() =>
    {
        watchers.forEach((watcher) =>
        {
            watcher.close();
        });
    });
}

function _analyze(done)
{
    analyze = true;
    done();
}

function _serve(done)
{
    let args = process.argv.slice(3);
    _startElectron([".", ...args]);
    done();
}

function _debug(done)
{
    let args = process.argv.slice(3);
    _startElectron([".", "--inspect=9229", ...args]);
    done();
}

function _create_ops_dirs(done)
{
    const opsPath = path.join("./src", config.path.ops);
    fs.rmSync("ops", { "recursive": true, "force": true });
    mkdirp.sync(path.join(opsPath, "/base/"));
    mkdirp.sync(path.join(opsPath, "/extensions/"));
    mkdirp.sync(path.join(opsPath, "/patches/"));
    mkdirp.sync(path.join(opsPath, "/teams/"));
    mkdirp.sync(path.join(opsPath, "/users/"));
    done();
}

function _libs_copy(done)
{
    const source = path.join("./src", distConfig.sourcePath.libs);
    const target = path.join("./src", distConfig.path.libs);
    mkdirp.sync(target);
    if (fs.existsSync(source))
    {
        logger.info("Copying libs from", source, "to", target);
        return gulp.src(source + "**", { "encoding": false }).pipe(gulp.dest(target));
    }
    else
    {
        logger.error("FAILED to copy libs from", source, "to", target);
        done();
    }
}

function _corelibs_copy(done)
{
    const source = path.join("./src", distConfig.sourcePath.corelibs);
    const target = path.join("./src", distConfig.path.corelibs);
    mkdirp.sync(target);
    if (fs.existsSync(source))
    {
        logger.info("Copying corelibs from", source, "to", target);
        return gulp.src(source + "**", { "encoding": false }).pipe(gulp.dest(target));
    }
    else
    {
        logger.error("FAILED to copy corelibs from", source, "to", target);
        done();
    }
}

function _core_ops_copy(done)
{
    const source = path.join("./src", distConfig.sourcePath.ops, "/base/");
    const target = path.join("./src", distConfig.path.ops, "/base/");
    mkdirp.sync(target);
    if (fs.existsSync(source))
    {
        logger.info("Copying ops from", source, "to", target);
        return gulp.src(source + "**", { "encoding": false }).pipe(gulp.dest(target));
    }
    else
    {
        logger.error("FAILED to copy ops from", source, "to", target);
        done();
    }
}

function _extension_ops_copy(done)
{
    const source = path.join("./src", distConfig.sourcePath.ops, "/extensions/");
    const target = path.join("./src", distConfig.path.ops, "/extensions/");
    mkdirp.sync(target);
    if (fs.existsSync(source))
    {
        const extensionGlobs = [];
        const allExtensions = fs.readdirSync(source);
        allExtensions.forEach((extension) =>
        {
            if (extension.startsWith("Ops."))
            {
                const configFile = path.join(source, extension, extension + ".json");
                if (fs.existsSync(configFile))
                {
                    try
                    {
                        const extensionConfig = jsonfile.readFileSync(configFile);
                        if (extensionConfig.visibility !== "private")
                        {
                            extensionGlobs.push(path.join(source, extension, "**"));
                        }
                    }
                    catch (e)
                    {
                        logger.warn("FAILED to parse extension config", configFile, "treating as public extension");
                        extensionGlobs.push(path.join(source, extension, "**"));
                    }
                }
                else
                {
                    extensionGlobs.push(path.join(source, extension, "**"));
                }
            }
        });
        logger.info("Copying public/unlisted extensions from", source, "to", target);
        return gulp.src(extensionGlobs, { "encoding": false, "base": source }).pipe(gulp.dest(target));
    }
    else
    {
        logger.warn("FAILED to copy extensions from", source, "to", target);
        done();
    }
}

function _additional_ops_copy(done)
{
    // ops from other repos (externalOps in cables_defaults.json), checked out to ../gen/electron/external_ops/
    const repos = distConfig.externalOps || [];
    const opsPath = path.join("./src", distConfig.path.ops);
    repos.forEach((repo) =>
    {
        const source = path.join("../gen/electron/external_ops/", path.basename(repo.repo));
        if (!fs.existsSync(source))
        {
            logger.info("\x1b[33m" + repo.repo, "not found at", source, "skipping its ops\x1b[0m");
            return;
        }
        const wantedOps = repo.ops || [];
        // op dirs can be on the top level or inside (nested) namespace dirs
        const opDirs = [];
        const findOpDirs = (dir) =>
        {
            fs.readdirSync(dir).forEach((dirName) =>
            {
                const subDir = path.join(dir, dirName);
                if (!dirName.startsWith("Ops.") || !fs.statSync(subDir).isDirectory()) return;
                if (fs.existsSync(path.join(subDir, dirName + ".js"))) opDirs.push(subDir);
                else findOpDirs(subDir);
            });
        };
        findOpDirs(source);
        opDirs.forEach((opDir) =>
        {
            const name = path.basename(opDir);
            if (wantedOps.length > 0 && !wantedOps.some((wanted) => { return wanted.endsWith(".") ? name.startsWith(wanted) : name === wanted || name.startsWith(wanted + "."); })) return;
            // copy ops into proper places
            let target = path.join(opsPath, "base", name);
            if (name.startsWith("Ops.Extension."))
            {
                const extension = name.split(".").slice(0, 3).join(".");
                target = path.join(opsPath, "extensions", extension, name);
            }
            if (name.startsWith("Ops.Team."))
            {
                const extension = name.split(".").slice(0, 3).join(".");
                target = path.join(opsPath, "teams", extension, name);
            }
            logger.info("Copying", name, "from", repo.repo, "to", target);
            fs.cpSync(opDir, target, { "recursive": true, "filter": (src) => { return path.basename(src) !== "node_modules"; } });
        });
    });
    done();
}

function _ui_copy(done)
{
    const source = path.join("./src", distConfig.sourcePath.uiDist);
    const target = path.join("./src", distConfig.path.uiDist);
    mkdirp.sync(target);
    if (fs.existsSync(source))
    {
        logger.info("Copying ui from", source, "to", target);
        return gulp.src(source + "**", { "encoding": false }).pipe(gulp.dest(target));
    }
    else
    {
        logger.error("FAILED to copy ui from", source, "to", target);
        done();
    }
}

function _editor_scripts_webpack(done)
{
    getBuildInfo((buildInfo) =>
    {
        webpack(webpackElectronConfig(isLiveBuild, buildInfo, minify, analyze, config.sourceMap), (err, stats) =>
        {
            if (err) done(err);
            if (stats.hasErrors())
            {
                done(new Error(getWebpackErrorMessage(stats)));
            }
            else
            {
                done();
            }
        });
    });
}

function getWebpackErrorMessage(stats)
{
    let errorMessage = stats.compilation.errors.join("\n");
    const errorsWarnings = stats.toJson("errors-warnings");
    if (errorsWarnings && errorsWarnings.errors)
    {
        const modules = errorsWarnings.errors.filter((e) => { return !!e.moduleIdentifier; });
        if (modules && modules.length > 0)
        {
            modules.forEach((m) =>
            {
                const parts = m.moduleIdentifier.split("|");
                const filename = parts.length > 0 ? parts[1] : m.moduleIdentifier;
                const em = m.message.split("\n");
                errorMessage = filename + ":" + m.loc + " - " + em[0] || m.message;
            });
        }
    }
    return errorMessage;
}

const getBuildInfo = (cb) =>
{
    const date = new Date();
    git.getLastCommit((err, commit) =>
    {
        const info = {
            "timestamp": date.getTime(),
            "created": date.toISOString(),
            "git": {
                "branch": commit.branch,
                "commit": commit.hash,
                "date": commit.committedOn,
                "message": commit.subject
            }
        };
        if (commit.tags && commit.tags.length > 0)
        {
            info.git.tag = commit.tags[0];
        }
        cb(info);
    });
};

/*
 * -------------------------------------------------------------------------------------------
 * MAIN TASKS
 * -------------------------------------------------------------------------------------------
 */

const defaultSeries = gulp.series(
    _editor_scripts_webpack
);

gulp.task("build", gulp.series(
    _create_ops_dirs,
    gulp.parallel(
        defaultSeries,
        _corelibs_copy,
        _core_ops_copy,
        _extension_ops_copy,
        _libs_copy,
        _ui_copy
    ),
    // after all other ops
    _additional_ops_copy
));

gulp.task("analyze", gulp.series(_analyze, defaultSeries));

gulp.task("watch", gulp.series(
    defaultSeries,
    gulp.parallel(
        _serve,
        _watch
    )
));

gulp.task("debug", gulp.series(
    defaultSeries,
    gulp.parallel(
        _debug,
        _watch
    )
));
