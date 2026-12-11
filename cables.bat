@echo off
rem starts cables electron from this repo, restarts it when "Restart" was chosen after code changes
cd /d "%~dp0"
:start
if exist .restart del .restart
node_modules\electron\dist\electron.exe %* .
if exist .restart goto start
