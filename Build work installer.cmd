@echo off
rem Double-click to build "Communication Hub Work Setup.exe" from the client file IT sent back.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-work-installer.ps1" %*
