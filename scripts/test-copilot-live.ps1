# Real Microsoft 365 Copilot desktop exercise. Only created test threads receive input.
# No mouse, clipboard, account files or browser credentials.
param([ValidateSet('Run','Check')][string]$Mode='Check',[ValidatePattern('^[A-Z0-9]{6,12}$')][string]$RunId=([Guid]::NewGuid().ToString('N').Substring(0,8).ToUpperInvariant()))
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$uia=[System.Windows.Automation.AutomationElement]
$tree=[System.Windows.Automation.TreeScope]::Descendants
$pat=[System.Windows.Automation.ValuePattern]::Pattern
$invoke=[System.Windows.Automation.InvokePattern]::Pattern
$origin='http://127.0.0.1:17862'
$headers=@{Origin=$origin;'X-Audit-Action'='local'}
$tag="QY-$RunId"
function Test-QyBlank([string]$Text){
 $value=$Text.Trim() -replace '[\u200B\uFEFF\uFFFC]',''
 return (!$value -or $value -in '向 Copilot 发送消息','向 Copilot 提问','询问 Copilot','向 Copilot 发送消息。','Message Copilot','Ask Copilot')
}
function Get-QyView {
 $ed=$w.FindFirst($tree,[System.Windows.Automation.PropertyCondition]::new($uia::AutomationIdProperty,'m365-chat-editor-target-element'))
 if(!$ed -or $ed.Current.IsPassword){throw 'No chat editor'}
 $doc=$ed
 while($doc -and $doc.Current.ControlType -ne [System.Windows.Automation.ControlType]::Document){$doc=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($doc)}
 if(!$doc){throw 'Missing document'}
 $uri=[uri]$doc.GetCurrentPattern($pat).Current.Value
 if($uri.Scheme -ne 'https' -or $uri.Host -ne 'cr.m365copilotapp.svc.cloud.microsoft'){throw 'Unexpected chat host'}
 $chat=''
 if($uri.AbsolutePath -match '/chat/conversation/([a-f0-9-]{36})/?$'){$chat=$Matches[1]}
 $articles=$doc.FindAll($tree,[System.Windows.Automation.PropertyCondition]::new($uia::ControlTypeProperty,[System.Windows.Automation.ControlType]::Group))
 $questions=@()
 $answers=@()
 foreach($article in $articles){
  $value=$article.Current.Name
  if($value -match '(?s)^\s*(You said|你说|您说|你說|您說)\s*[:：]\s*(.+)$'){$questions+=$Matches[2].Trim()}
  elseif($value -match '(?s)^\s*(Copilot said|Copilot\s*[说說])\s*[:：]\s*(.+)$'){$answers+=$Matches[2].Trim()}
 }
 $buttons=$doc.FindAll($tree,[System.Windows.Automation.PropertyCondition]::new($uia::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button))
 $gen=$false
 $send=@()
 foreach($button in $buttons){
   $label=$button.Current.Name
   if($label -match '^(Stop (generating|responding|response)|停止(生成|响应|回應|回答))'){$gen=$true}
   if($label -match '^(?:发送|发送消息|发送提示|提交|发送给 Copilot|发送到 Copilot|Send|Send message|Submit|Send prompt)(?:\s*[（(].{0,16}[)）])?$' -and $button.Current.IsEnabled){$send+=$button}
 }
 $vp=$ed.GetCurrentPattern($pat)
 return [pscustomobject]@{Window=$w;Doc=$doc;Editor=$vp;Chat=$chat;Questions=$questions;Answers=$answers;Draft=$vp.Current.Value;Generating=$gen;Send=$send;Buttons=$buttons}
}
function Open-QyThread([string]$Target){
 $before=Get-QyView
 if($before.Draft -or $before.Generating){throw 'Existing draft or active generation'}
 $links=$w.FindAll($tree,[System.Windows.Automation.PropertyCondition]::new($uia::ControlTypeProperty,[System.Windows.Automation.ControlType]::Hyperlink))
 $matching=@()
 foreach($link in $links){
  if(!$Target){
   if($link.Current.Name -match '^(新建聊天|New chat)$'){$matching+=$link}
  }else{
   try{
    $address=[uri]$link.GetCurrentPattern($pat).Current.Value
    if($address.Host -eq 'cr.m365copilotapp.svc.cloud.microsoft' -and $address.AbsolutePath -match ('/chat/conversation/'+[regex]::Escape($Target)+'/?$')){$matching+=$link}
   }catch{}
  }
 }
 if($matching.Count -lt 1 -or (!$Target -and $matching.Count -ne 1)){throw 'No verified chat link'}
 $matching[-1].GetCurrentPattern($invoke).Invoke()
 $limit=[DateTime]::UtcNow.AddSeconds(18)
 do{
  Start-Sleep -Milliseconds 450
  try{$v=Get-QyView}catch{continue}
  if($Target -and $v.Chat -eq $Target -and $v.Questions.Count -gt 0 -and ($v.Questions -join ' ').Contains($tag)){return}
  if(!$Target -and !$v.Draft -and $v.Questions.Count -eq 0 -and $v.Answers.Count -eq 0 -and !$v.Generating -and (!$v.Chat -or $v.Chat -ne $before.Chat)){return}
 }while([DateTime]::UtcNow -lt $limit)
 throw 'Could not confirm selected conversation'
}
function Get-QyEvidence([string]$Step){
 $probe="QY-$RunId-$Step"
 $groups=Invoke-RestMethod -Uri "$origin/dialogues/search" -Headers $headers -ContentType 'application/json' -Method Post -Body (@{q=$probe;activity=$true}|ConvertTo-Json -Compress) -NoProxy -TimeoutSec 7
 $found=@()
 foreach($g in $groups.groups){
  if($g.source -notin 'microsoft-copilot-uia','microsoft-copilot-csv'){continue}
  $row=Invoke-RestMethod -Uri "$origin/dialogues/search" -Headers $headers -ContentType 'application/json' -Method Post -Body (@{source=$g.source;key=$g.key}|ConvertTo-Json -Compress) -NoProxy -TimeoutSec 7
  foreach($turn in $row.detail.turns){
   $prompt=@($turn.messages | Where-Object {$_.role -eq 'user' -and $_.text -and $_.text.Contains($probe)})
   if($prompt.Count){
    $answer=@($turn.messages | Where-Object {$_.role -eq 'assistant' -and $_.text -and $_.text.Contains("OK-$RunId-$Step")})
    $found+=[pscustomobject]@{Source=$g.source;Session=$g.session;Reply=$answer.Count -eq 1;Messages=$turn.messages.Count}
   }
  }
 }
 return $found
}
function Get-QyPlain([string]$value){
 return ($value -replace '[\u200B\uFEFF\uFFFC\u2060]','').Replace([char]160,[char]32).Trim()
}
function Send-QyTest([string]$Step,[string]$Expected){
 $message="QY-$RunId-$Step Reply only OK-$RunId-$Step"
 $v=Get-QyView
 if($v.Generating -or $v.Editor.Current.IsReadOnly){throw 'Editor busy'}
 if($Expected){
   if($v.Chat -ne $Expected -or $v.Questions.Count -lt 1 -or @($v.Questions | Where-Object {!$_.StartsWith($tag)}).Count){throw 'Not the test conversation'}
 }elseif($v.Questions.Count -or $v.Answers.Count){throw 'New conversation not blank'}
 if(@(Get-QyEvidence $Step).Count){throw 'Test step already exists'}
 $editBox=$w.FindFirst($tree,[System.Windows.Automation.PropertyCondition]::new($uia::AutomationIdProperty,'m365-chat-editor-target-element'))
 $textPattern=[System.Windows.Automation.TextPattern]::Pattern
 $initial=Get-QyPlain ($editBox.GetCurrentPattern($textPattern).DocumentRange.GetText(-1))
 $currentValue=Get-QyPlain $v.Editor.Current.Value
 if($currentValue -and (!$message.StartsWith($currentValue,[StringComparison]::Ordinal) -or $currentValue.Length -lt 5 -or $initial -cne $currentValue)){throw 'Unrelated draft'}
 if(!$currentValue -and !(Test-QyBlank $initial)){throw 'Unexpected draft'}
 if($currentValue -cne $message){
   $editBox.SetFocus()
   Start-Sleep -Milliseconds 350
   Add-Type -AssemblyName System.Windows.Forms
   function Confirm-QyEditor {
     $current=$uia::FocusedElement
     if(!$current -or ![System.Windows.Automation.Automation]::Compare($editBox,$current) -or $current.Current.AutomationId -ne 'm365-chat-editor-target-element' -or $current.Current.IsPassword -or !$editBox.Current.HasKeyboardFocus){throw 'Test editor lacks focus'}
   }
   Confirm-QyEditor
   if((Get-QyPlain $v.Editor.Current.Value) -cne $currentValue){throw 'Draft changed'}
   $typed=$currentValue
   for($k=$typed.Length;$k -lt $message.Length;$k++){
     Confirm-QyEditor
     if((Get-QyPlain $v.Editor.Current.Value) -cne $message.Substring(0,$k).TrimEnd()){throw 'Draft changed during input'}
     $target=$message.Substring(0,$k+1).TrimEnd()
     $letter=[string]$message[$k]
     for($retry=0;$retry -lt 2;$retry++){
       Confirm-QyEditor
       [System.Windows.Forms.SendKeys]::SendWait($letter)
       $deadline=[DateTime]::UtcNow.AddMilliseconds(850)
       do{
         Start-Sleep -Milliseconds 95
         $typed=Get-QyPlain $v.Editor.Current.Value
         if($typed -ceq $target){break}
       }while([DateTime]::UtcNow -lt $deadline)
       if($typed -ceq $target){break}
       if($typed -cne $message.Substring(0,$k).TrimEnd()){throw 'Unexpected editor text'}
     }
     if($typed -cne $target){throw ('Incomplete test input at '+($k+1))}
   }
 }
 $until=[DateTime]::UtcNow.AddSeconds(9)
 do{
   Start-Sleep -Milliseconds 340
   $check=Get-QyView
   if($check.Chat -ne $v.Chat -or $check.Generating){throw 'Conversation changed before submitting'}
   if((Get-QyPlain $check.Draft) -ceq $message -and $check.Send.Count -eq 1){break}
 }while([DateTime]::UtcNow -lt $until)
 if((Get-QyPlain $check.Draft) -cne $message -or $check.Send.Count -ne 1){throw 'Test text or send action not verified'}
 if((Get-QyPlain $check.Editor.Current.Value) -cne $message){throw 'Input changed'}
 $sent=[DateTime]::UtcNow
 $check.Send[0].GetCurrentPattern($invoke).Invoke()
 Write-Output "Sent $Step" | Out-Host
 $chat=$null
 $limit=$sent.AddSeconds(115)
 $complete=0
 do{
  Start-Sleep -Milliseconds 950
  try{$view=Get-QyView}catch{continue}
  if($view.Questions -contains $message -and $view.Chat){
   if($Expected -and $view.Chat -ne $Expected){throw 'Thread changed'}
   $chat=$view.Chat
   if(!$view.Generating -and $view.Answers.Count -and $view.Answers[-1].Contains("OK-$RunId-$Step")){$complete++}else{$complete=0}
   if($complete -ge 2){
    $evidence=@(Get-QyEvidence $Step)
    $paired=@($evidence | Where-Object {$_.Reply}).Count
    if($paired -or $complete -ge 9){
     Write-Output "Step $Step completed. Qianyuan hits $($evidence.Count), paired $paired, elapsed $([int]([DateTime]::UtcNow-$sent).TotalSeconds)s" | Out-Host
     return $chat
    }
   }
  }
 }while([DateTime]::UtcNow -lt $limit)
 throw 'No verified test response within the observation window'
}
function Get-QyReport {
 $items=@{}
 foreach($step in 'A1','A2','B1','A3'){
  $e=@(Get-QyEvidence $step)
  $items[$step]=$e
  Write-Output ([pscustomobject]@{Step=$step;Matches=$e.Count;Paired=@($e | Where-Object {$_.Reply}).Count;Source=($e.Source -join ',')})
 }
 $complete=$true
 foreach($step in 'A1','A2','B1','A3'){
   if($items[$step].Count -ne 1 -or !$items[$step][0].Reply -or $items[$step][0].Messages -ne 2){$complete=$false}
 }
 if(!$complete){throw 'One or more test pairs are missing or duplicated'}
 $a=$items['A1'][0].Session
 $source=$items['A1'][0].Source
 $consistent=$items['A2'][0].Session -eq $a -and $items['A3'][0].Session -eq $a -and $items['B1'][0].Session -ne $a
 foreach($step in 'A2','B1','A3'){if($items[$step][0].Source -ne $source){$consistent=$false}}
 if(!$consistent){throw 'Thread assignment or source mismatch'}
 Write-Output ("PASS A1=A2=A3, B distinct, four pairs, source "+$source)
}
Write-Output "Run $RunId"
if($Mode -eq 'Check'){Get-QyReport;return}
$clients=@(Get-Process -Name 'copilotapp' -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowHandle -ne 0 -and $_.Path -match '\\Microsoft\\Copilot\\Application\\copilotapp.exe$'})
if($clients.Count -ne 1){throw 'Expected a single official desktop window'}
$w=$uia::FromHandle($clients[0].MainWindowHandle)
if((Get-QyView).Chat -or (Get-QyView).Questions.Count -or (Get-QyView).Answers.Count){Open-QyThread ''}
$first=Send-QyTest 'A1' ''
$second=Send-QyTest 'A2' $first
Open-QyThread ''
$other=Send-QyTest 'B1' ''
if(!$other -or !$first -or $other -eq $first){throw 'Second conversation was not distinct'}
Open-QyThread $first
$back=Send-QyTest 'A3' $first
Write-Output ("Desktop routes matched "+($first -eq $second -and $first -eq $back -and $first -ne $other))
Get-QyReport
