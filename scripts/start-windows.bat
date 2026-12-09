@echo off
setlocal
title IELTS Workspace
cd /d "%~dp0.."

rem === IELTS Workspace launcher (Windows) =====================================
rem Serves the last `npm run build` of THIS folder with THIS folder's data\.
rem One code tree, one database: nothing to re-package after a change, no
rem second copy of the learning history. After a code change run
rem `npm run build`, then start this again.

netstat -ano | findstr /R /C:":3000 .*LISTENING" >nul 2>nul
if not errorlevel 1 (
  echo IELTS Workspace is already running - opening your browser.
  start "" http://localhost:3000
  exit /b 0
)

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js was not found. Install Node.js 22 from https://nodejs.org and try again.
  echo.
  pause
  exit /b 1
)
if not exist "node_modules\next\dist\bin\next" (
  echo.
  echo  Dependencies are missing. Follow the Windows install steps in README.md.
  echo.
  pause
  exit /b 1
)
if not exist ".next\BUILD_ID" (
  echo.
  echo  No build found. In this folder run:  npm run build
  echo.
  pause
  exit /b 1
)

echo.
echo  ================================================
echo    IELTS Learning Workspace
echo  ================================================
echo.
echo  Starting - your browser opens at http://localhost:3000.
echo  [!] Keep this window OPEN while studying.
echo  ================================================
echo.

start /b cmd /c "timeout /t 6 /nobreak >nul & start http://localhost:3000"
node node_modules\next\dist\bin\next start -H 127.0.0.1 -p 3000

echo.
echo  App stopped. If you saw an error above, take a screenshot.
pause
