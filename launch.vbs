' OpenRouter Chat launcher
' Starts the local Node.js server in the background (reusing it if it is already
' running) and opens the app in the default browser.
' Pass /nobrowser to skip opening the browser (useful for testing).

Option Explicit

Const APP_URL = "http://localhost:3000/"
Const APP_TITLE = "<title>OpenRouter Chat</title>"
Const STARTUP_TIMEOUT_MS = 20000
Const POLL_INTERVAL_MS = 500

Dim fso, shell, scriptDir, serverJs, nodeExe, ready, attempts, i
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
serverJs = fso.BuildPath(scriptDir, "server.js")

If Not fso.FileExists(serverJs) Then
  MsgBox "Could not find server.js next to this launcher:" & vbCrLf & serverJs, vbCritical, "OpenRouter Chat"
  WScript.Quit 1
End If

If Not IsAppRunning(APP_URL) Then
  nodeExe = FindNode()
  If nodeExe = "" Then
    MsgBox "Node.js was not found." & vbCrLf & vbCrLf & _
           "Install Node.js 18 or newer from https://nodejs.org/ and try again.", vbCritical, "OpenRouter Chat"
    WScript.Quit 1
  End If

  shell.CurrentDirectory = scriptDir
  On Error Resume Next
  shell.Run """" & nodeExe & """ """ & serverJs & """", 0, False
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    MsgBox "Node.js could not be started." & vbCrLf & vbCrLf & _
           "Install Node.js 18 or newer from https://nodejs.org/ and try again.", vbCritical, "OpenRouter Chat"
    WScript.Quit 1
  End If
  On Error GoTo 0

  ready = False
  attempts = Int(STARTUP_TIMEOUT_MS / POLL_INTERVAL_MS)
  For i = 1 To attempts
    WScript.Sleep POLL_INTERVAL_MS
    If IsAppRunning(APP_URL) Then
      ready = True
      Exit For
    End If
  Next

  If Not ready Then
    If IsSomethingListening(APP_URL) Then
      MsgBox "Port 3000 is in use by another application." & vbCrLf & vbCrLf & _
             "Close that application and try again.", vbExclamation, "OpenRouter Chat"
    Else
      MsgBox "OpenRouter Chat did not start within " & Round(STARTUP_TIMEOUT_MS / 1000) & " seconds." & vbCrLf & vbCrLf & _
             "To see the error, open a terminal in:" & vbCrLf & scriptDir & vbCrLf & _
             "and run: node server.js", vbCritical, "OpenRouter Chat"
    End If
    WScript.Quit 1
  End If
End If

If Not WScript.Arguments.Named.Exists("nobrowser") Then
  shell.Run APP_URL, 1, False
End If

' ----- Helpers -----

Function FindNode()
  Dim candidates, candidate
  FindNode = ""
  candidates = Array( _
    shell.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe"), _
    shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%\nodejs\node.exe"), _
    shell.ExpandEnvironmentStrings("%LOCALAPPDATA%\Programs\nodejs\node.exe"))
  For Each candidate In candidates
    If fso.FileExists(candidate) Then
      FindNode = candidate
      Exit Function
    End If
  Next
  ' Fall back to whatever "node" resolves to on PATH.
  FindNode = "node"
End Function

Function HttpGetStatusAndBody(url, ByRef body)
  Dim req
  body = ""
  HttpGetStatusAndBody = 0
  On Error Resume Next
  Set req = CreateObject("WinHttp.WinHttpRequest.5.1")
  req.SetTimeouts 500, 500, 500, 1500
  req.Open "GET", url, False
  req.SetProxy 1
  Err.Clear
  req.Send
  If Err.Number = 0 Then
    HttpGetStatusAndBody = req.Status
    body = req.ResponseText
  End If
  Err.Clear
  On Error GoTo 0
End Function

Function IsAppRunning(url)
  Dim status, body
  status = HttpGetStatusAndBody(url, body)
  IsAppRunning = (status = 200) And (InStr(body, APP_TITLE) > 0)
End Function

Function IsSomethingListening(url)
  Dim status, body
  status = HttpGetStatusAndBody(url, body)
  IsSomethingListening = (status <> 0)
End Function
