@echo off
rem Starts the local test version of the YouthStudio headquarters on Windows. Double-click it.
rem It works from the project folder, or from the folder that holds the downloaded ZIP file. It asks before it installs anything.
setlocal EnableExtensions DisableDelayedExpansion
title YouthStudio headquarters
set "NAME=my-project-claude-eager-ritchie-riuc5t"
rem In the user's own folder: other accounts on the computer can write to a new folder directly under C:\.
set "ROOT=%USERPROFILE%\youthstudio"
set "PATH=%PATH%;%ProgramFiles%\nodejs"
rem Windows' own tools by their full path, so that a program of the same name in Downloads is never started.
set "SYS=%SystemRoot%\System32"
set "NoDefaultCurrentDirectoryInExePath=1"

echo.
echo   YouthStudio headquarters: local test version
echo.

rem 1. The project
set "APP="
if exist "%~dp0scripts\hq-local.mjs" set "APP=%~dp0."
if not defined APP if exist "%ROOT%\%NAME%\scripts\hq-local.mjs" set "APP=%ROOT%\%NAME%"
if defined APP goto project
set "ZIP="
if exist "%USERPROFILE%\Downloads\%NAME%.zip" set "ZIP=%USERPROFILE%\Downloads\%NAME%.zip"
if exist "%~dp0%NAME%.zip" set "ZIP=%~dp0%NAME%.zip"
if not defined ZIP goto nozip
echo   Extracting the project to %ROOT%
if not exist "%ROOT%" mkdir "%ROOT%"
cd /d "%ROOT%"
if errorlevel 1 goto failed
rem Without paths on its command line, because it can misread names in other alphabets.
"%SYS%\tar.exe" -xf - < "%ZIP%"
if errorlevel 1 goto failed
if not exist "%ROOT%\%NAME%\scripts\hq-local.mjs" goto nozip
set "APP=%ROOT%\%NAME%"
:project
echo   Project: %APP%
cd /d "%APP%"
if errorlevel 1 goto failed

rem 2. Node.js
"%SYS%\where.exe" npm.cmd >nul 2>nul
if not errorlevel 1 goto node
echo.
echo   Node.js is missing. It is the free program that runs the headquarters.
"%SYS%\where.exe" winget.exe >nul 2>nul
if errorlevel 1 goto bysite
"%SYS%\choice.exe" /c YN /m "  Install Node.js LTS now, from its publisher (OpenJS Foundation)"
rem Only a clear Y installs. An interrupted or failed question counts as no.
if not "%errorlevel%"=="1" goto declined
winget.exe install --exact --id OpenJS.NodeJS.LTS --source winget
"%SYS%\where.exe" npm.cmd >nul 2>nul
if errorlevel 1 goto bysite
:node
for /f "delims=" %%v in ('node -v') do echo   Node.js: %%v

rem 3. The browser opens by itself once the headquarters answers. It stops looking after 20 minutes.
start "" /b "%SYS%\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "for($i=0;$i -lt 600;$i++){ if((& $env:SYS\curl.exe -s -m 5 http://127.0.0.1:3000/api/hq/health) -match 'database.:true'){ Start-Process 'http://localhost:3000/hq'; exit }; Start-Sleep 2 }"

rem 4. Packages, build and start. The first time takes several minutes.
echo.
call npm.cmd run hq:local
goto end

:nozip
echo   The project was not found. Put this file in the same folder as %NAME%.zip and try again.
goto end
:bysite
echo   Install the LTS version from https://nodejs.org, then double-click this file again.
goto end
:declined
echo   Nothing was installed.
goto end
:failed
echo   That step failed. The lines above say why.
:end
echo.
pause
