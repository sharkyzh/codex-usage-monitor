import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { MonitorError } from './core'

// Only fixed scripts run. Inputs, including the session, travel over anonymous pipes.
function run(script: string, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new MonitorError('storage'))
    const shell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const child = spawn(shell, ['-NoProfile', '-STA', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); " + script
    ], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    const fail = () => reject(new MonitorError('storage'))
    child.once('error', fail)
    child.stdin.once('error', fail)
    let result = ''
    child.stdout.on('data', part => result += part)
    child.once('close', code => code === 0 ? resolve(result.trim()) : fail())
    child.stdin.end(Buffer.from(input).toString('base64'))
  })
}

export async function passwordPrompt(address: string, username: string, autoLogin = false) {
  const result = await run(String.raw`
    Add-Type -AssemblyName PresentationFramework
    $dark = $false
    try { $dark = (Get-ItemPropertyValue 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' 'AppsUseLightTheme') -eq 0 } catch {}
    $brush = { param($hex) (New-Object Windows.Media.BrushConverter).ConvertFromString($hex) }
    $w = New-Object Windows.Window
    $w.Title = 'Usage Monitor'
    $w.SizeToContent = 'Height'
    $w.Width = 420
    $w.WindowStartupLocation = 'CenterScreen'
    $w.ResizeMode = 'NoResize'
    $w.Topmost = $true
    $w.Background = & $brush $(if ($dark) { '#1c1e23' } else { '#ffffff' })
    $p = New-Object Windows.Controls.StackPanel
    $p.Margin = '20'
    $w.Content = $p
    $label = New-Object Windows.Controls.TextBlock
    $label.TextWrapping = 'Wrap'
    $label.Foreground = & $brush $(if ($dark) { '#eef0f5' } else { '#1c2026' })
    $label.Text = [Text.Encoding]::UTF8.GetString($bytes)
    [void]$p.Children.Add($label)
    $box = New-Object Windows.Controls.PasswordBox
    $box.Margin = '0,12,0,16'
    $box.Padding = '6'
    $box.Background = & $brush $(if ($dark) { '#111216' } else { '#ffffff' })
    $box.Foreground = & $brush $(if ($dark) { '#eef0f5' } else { '#1c2026' })
    $box.CaretBrush = & $brush $(if ($dark) { '#eef0f5' } else { '#1c2026' })
    $box.BorderBrush = & $brush $(if ($dark) { '#6c727d' } else { '#8b9096' })
    [void]$p.Children.Add($box)
    $bg = if ($dark) { '#0c6e61' } else { '#095952' }
    $hover = if ($dark) { '#1f7b6f' } else { '#0b4f4a' }
    $ok = New-Object Windows.Controls.Button
    $ok.Content = '登录'
    $ok.IsDefault = $true
    $ok.Padding = '10,7'
    $ok.Background = & $brush $bg
    $ok.Foreground = & $brush '#ffffff'
    $ok.FontWeight = 'SemiBold'
    $ok.Cursor = 'Hand'
    $ok.Template = [Windows.Markup.XamlReader]::Parse("<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml' TargetType='Button'><Border x:Name='b' Background='{TemplateBinding Background}' CornerRadius='6' Padding='{TemplateBinding Padding}'><ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/></Border><ControlTemplate.Triggers><Trigger Property='IsMouseOver' Value='True'><Setter TargetName='b' Property='Background' Value='$hover'/></Trigger></ControlTemplate.Triggers></ControlTemplate>")
    $ok.Add_Click({ $w.DialogResult = $true })
    [void]$p.Children.Add($ok)
    $w.Add_ContentRendered({ [void]$box.Focus() })
    if ($w.ShowDialog()) { [Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($box.Password))) }
  `, '确认登录地址和账号后输入密码\n' + address + '\n' + username + '\n' +
    (autoLogin ? '登录成功后将在本机加密保存密码，用于自动登录。' : '密码仅用于本次登录。'))
  return Buffer.from(result, 'base64').toString()
}

const dpapi = 'Add-Type -AssemblyName System.Security; $scope=[Security.Cryptography.DataProtectionScope]::CurrentUser; '
export async function seal(text: string) {
  return run(dpapi + '[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($bytes,$null,$scope)))', text)
}
export async function unseal(cipher: string) {
  const value = await run(dpapi + '$payload=[Convert]::FromBase64String([Text.Encoding]::UTF8.GetString($bytes)); [Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($payload,$null,$scope)))', cipher)
  return Buffer.from(value, 'base64').toString()
}
