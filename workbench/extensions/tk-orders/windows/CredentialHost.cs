using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class CredentialHost
{
    private static readonly string DataFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "HTCERP-TKOrders");
    private static readonly string LoginFile = Path.Combine(DataFolder, "login.dpapi");
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    private const string ExtensionId = "lffdoipecgjkihdngjennkeeggimemgp";
    private const string HostName = "com.htcerp.tk_orders";

    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--install")
        {
            try
            {
                Register(args[1]);
                Configure();
            }
            catch
            {
                MessageBox.Show("登录组件安装失败，请确认浏览器和 Windows 用户，再运行一次。", "TK 订单采集");
            }
            return;
        }
        if (args.Length == 1 && args[0] == "--configure")
        {
            Configure();
            return;
        }

        Dictionary<string, string> response;
        try
        {
            response = ReadRequest(Console.OpenStandardInput());
        }
        catch
        {
            response = new Dictionary<string, string> { { "error", "credentials-unavailable" } };
        }
        byte[] encoded = Encoding.UTF8.GetBytes(Json.Serialize(response));
        using (var output = new BinaryWriter(Console.OpenStandardOutput()))
        {
            output.Write(encoded.Length);
            output.Write(encoded);
        }
    }

    private static void Register(string browser)
    {
        string vendor;
        if (browser == "Edge") vendor = @"Microsoft\Edge";
        else if (browser == "Chrome") vendor = @"Google\Chrome";
        else throw new ArgumentException("Unexpected browser");
        Directory.CreateDirectory(DataFolder);
        string path = Path.Combine(DataFolder, "native-host.json");
        var manifest = new Dictionary<string, object> {
            { "name", HostName }, { "description", "HTCERP TK Orders Credential Host" },
            { "path", Application.ExecutablePath }, { "type", "stdio" },
            { "allowed_origins", new [] { "chrome-extension://" + ExtensionId + "/" } },
        };
        File.WriteAllText(path, Json.Serialize(manifest), new UTF8Encoding(false));
        using (var key = Registry.CurrentUser.CreateSubKey(@"Software\" + vendor + @"\NativeMessagingHosts\" + HostName))
        {
            key.SetValue("", path, RegistryValueKind.String);
        }
    }

    private static Dictionary<string, string> ReadRequest(Stream stream)
    {
        using (var input = new BinaryReader(stream))
        {
            int length = input.ReadInt32();
            if (length < 1 || length > 1024) throw new InvalidDataException();
            byte[] bytes = input.ReadBytes(length);
            if (bytes.Length != length) throw new InvalidDataException();
            var request = Json.Deserialize<Dictionary<string, string>>(Encoding.UTF8.GetString(bytes));
            if (request.Count != 1 || !request.ContainsKey("action")) throw new InvalidDataException();
            if (request["action"] == "configure")
            {
                using (var window = Process.Start(new ProcessStartInfo(Application.ExecutablePath, "--configure") { UseShellExecute = true }))
                {
                    return new Dictionary<string, string> { { "opened", window == null ? "false" : "true" } };
                }
            }
            if (request["action"] != "get-login") throw new InvalidDataException();
            byte[] clear = ProtectedData.Unprotect(File.ReadAllBytes(LoginFile), null, DataProtectionScope.CurrentUser);
            try
            {
                return Json.Deserialize<Dictionary<string, string>>(Encoding.UTF8.GetString(clear));
            }
            finally
            {
                Array.Clear(clear, 0, clear.Length);
            }
        }
    }

    private static void Configure()
    {
        Application.EnableVisualStyles();
        using (var form = new Form { Text = "配置 TK 定制后台登录", ClientSize = new Size(420, 260), StartPosition = FormStartPosition.CenterScreen, FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false })
        {
            var grid = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(16), RowCount = 8, ColumnCount = 1 };
            var merchant = AddField(grid, "商户号", false);
            var username = AddField(grid, "手机号或用户名", false);
            var password = AddField(grid, "密码", true);
            grid.Controls.Add(new Label { AutoSize = true, Text = "自动登录入口为 http://htccustom.com。" });
            var save = new Button { Text = "保存到本机", AutoSize = true };
            grid.Controls.Add(save);
            form.Controls.Add(grid);
            form.AcceptButton = save;
            save.Click += delegate
            {
                if (string.IsNullOrWhiteSpace(merchant.Text) || string.IsNullOrWhiteSpace(username.Text) || string.IsNullOrEmpty(password.Text))
                {
                    MessageBox.Show(form, "请填完整的登录资料。", "TK 订单采集");
                    return;
                }
                try
                {
                    Save(merchant.Text.Trim(), username.Text.Trim(), password.Text);
                    password.Clear();
                    form.Close();
                }
                catch
                {
                    MessageBox.Show(form, "本机未能保存登录资料。", "TK 订单采集");
                }
            };
            Application.Run(form);
        }
    }

    private static TextBox AddField(TableLayoutPanel grid, string label, bool secret)
    {
        grid.Controls.Add(new Label { Text = label, AutoSize = true });
        var input = new TextBox { Dock = DockStyle.Fill, UseSystemPasswordChar = secret, MaxLength = 200 };
        grid.Controls.Add(input);
        return input;
    }

    private static void Save(string merchant, string username, string password)
    {
        var credentials = new Dictionary<string, string> { { "merchant", merchant }, { "username", username }, { "password", password } };
        byte[] clear = Encoding.UTF8.GetBytes(Json.Serialize(credentials));
        Directory.CreateDirectory(DataFolder);
        string temp = Path.Combine(DataFolder, Guid.NewGuid().ToString() + ".tmp");
        try
        {
            File.WriteAllBytes(temp, ProtectedData.Protect(clear, null, DataProtectionScope.CurrentUser));
            if (File.Exists(LoginFile)) File.Replace(temp, LoginFile, null);
            else File.Move(temp, LoginFile);
        }
        finally
        {
            Array.Clear(clear, 0, clear.Length);
            if (File.Exists(temp)) File.Delete(temp);
        }
    }
}
