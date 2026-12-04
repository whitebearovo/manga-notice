using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace MangaNotice
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            try { SetProcessDPIAware(); }
            catch { }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.ThreadException += delegate(object sender, System.Threading.ThreadExceptionEventArgs args)
            {
                MessageBox.Show(
                    "程序发生未处理错误：\n" + args.Exception.Message,
                    "漫画更新提醒",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            };

            Application.Run(new MainForm());
        }

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();
    }
}
