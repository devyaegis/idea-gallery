@echo off
rem Idea Gallery in its own window. Closing the window stops it.
rem   idea-gallery.bat [folder]      default: the folder you opened last (Ctrl+O picks another)
set ROOT=%~dp0
if exist "%ROOT%.venv\Scripts\pythonw.exe" (
  start "" "%ROOT%.venv\Scripts\pythonw.exe" "%ROOT%app\window.py" %*
) else (
  start "" pythonw "%ROOT%app\window.py" %*
)
