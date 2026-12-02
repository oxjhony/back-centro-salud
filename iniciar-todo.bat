@echo off
title Centro de Salud - entorno de desarrollo
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0iniciar-todo.ps1"
if errorlevel 1 pause
