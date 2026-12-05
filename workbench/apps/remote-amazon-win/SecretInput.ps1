function Insert-CollectorSecret($TextBox, [string]$Value) {
    $TextBox.SelectedText = $Value.Trim()
}

function Read-CollectorSecret([string]$Label, [switch]$Visible) {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $form = [Windows.Forms.Form]::new()
    try {
        $form.Text = 'HTCERP U4 - configuration'
        $form.ClientSize = [Drawing.Size]::new(452,122)
        $form.StartPosition = 'CenterScreen'
        $form.FormBorderStyle = 'FixedDialog'
        $form.MaximizeBox = $false
        $form.MinimizeBox = $false
        $form.TopMost = $true

        $caption = [Windows.Forms.Label]::new()
        $caption.Text = $Label
        $caption.AutoSize = $true
        $caption.Location = [Drawing.Point]::new(12,12)

        $field = [Windows.Forms.TextBox]::new()
        $field.UseSystemPasswordChar = -not $Visible.IsPresent
        $field.AccessibleName = $Label
        $field.SetBounds(12,36,330,25)

        $insert = ${function:Insert-CollectorSecret}
        $pasteSecret = {
            try {
                $value = [Windows.Forms.Clipboard]::GetText()
                if ($value) { & $insert $field $value }
                $field.Focus() | Out-Null
            } catch {
                [Windows.Forms.MessageBox]::Show($form, 'The clipboard could not be read. Copy the value and try again.', 'HTCERP U4') | Out-Null
            }
        }.GetNewClosure()

        $paste = [Windows.Forms.Button]::new()
        $paste.Text = 'Paste'
        $paste.SetBounds(350,34,88,28)
        $paste.Add_Click($pasteSecret)
        $field.Add_KeyDown({
            param($sender,$eventArgs)
            if ($eventArgs.Control -and $eventArgs.KeyCode -eq [Windows.Forms.Keys]::V) {
                $eventArgs.SuppressKeyPress = $true
                & $pasteSecret
            }
        }.GetNewClosure())

        $ok = [Windows.Forms.Button]::new()
        $ok.Text = 'OK'
        $ok.DialogResult = 'OK'
        $ok.SetBounds(256,80,86,28)
        $cancel = [Windows.Forms.Button]::new()
        $cancel.Text = 'Cancel'
        $cancel.DialogResult = 'Cancel'
        $cancel.SetBounds(350,80,88,28)

        $form.Controls.AddRange(@($caption,$field,$paste,$ok,$cancel))
        $form.AcceptButton = $ok
        $form.CancelButton = $cancel
        $form.ActiveControl = $field
        if ($form.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) { throw 'CONFIG_CANCELLED' }
        return $field.Text.Trim()
    } finally { $form.Dispose() }
}
