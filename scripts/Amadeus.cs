using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

internal static class Amadeus
{
    [STAThread]
    private static void Main()
    {
        string backend = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "backend");
        string python = Path.Combine(backend, @"venv\Scripts\pythonw.exe");
        try
        {
            if (!File.Exists(python))
                throw new FileNotFoundException(@"Lance d'abord scripts\install.bat dans le dossier Amadeus.");
            Process.Start(new ProcessStartInfo(python, "-m app.launcher desktop") {
                WorkingDirectory = backend, UseShellExecute = false, CreateNoWindow = true
            });
        }
        catch (Exception e)
        {
            MessageBox.Show(e.Message, "Amadeus", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
