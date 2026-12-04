using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace MangaNotice
{
    public sealed class MainForm : Form
    {
        private readonly AppLogger logger;
        private readonly MaterialStatusChip statusChip;
        private readonly Label protocolTextLabel;
        private readonly Label channelValueLabel;
        private readonly Label scheduleValueLabel;
        private readonly Label configPathLabel;
        private readonly Label footerLabel;
        private readonly RichTextBox logBox;
        private readonly MaterialButton startStopButton;
        private readonly MaterialButton checkNowButton;
        private BotRuntime runtime;
        private bool closing;

        public MainForm()
        {
            Text = "漫画更新提醒 - Manga Notice";
            StartPosition = FormStartPosition.CenterScreen;
            MinimumSize = new Size(940, 620);
            ClientSize = new Size(1080, 720);
            Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Regular, GraphicsUnit.Point);
            BackColor = MaterialPalette.Background;
            AutoScaleMode = AutoScaleMode.Dpi;
            DoubleBuffered = true;

            TableLayoutPanel root = new TableLayoutPanel();
            root.Dock = DockStyle.Fill;
            root.BackColor = MaterialPalette.Background;
            root.ColumnCount = 1;
            root.RowCount = 5;
            root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 92F));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 108F));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 56F));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 30F));
            root.Padding = new Padding(28, 20, 28, 14);
            Controls.Add(root);

            Panel header = BuildHeader(out protocolTextLabel);
            header.Margin = new Padding(0);
            root.Controls.Add(header, 0, 0);

            TableLayoutPanel cards = new TableLayoutPanel();
            cards.Dock = DockStyle.Fill;
            cards.BackColor = MaterialPalette.Background;
            cards.Margin = new Padding(0, 12, 0, 0);
            cards.ColumnCount = 3;
            cards.RowCount = 1;
            cards.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 22F));
            cards.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 42F));
            cards.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 36F));
            cards.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
            root.Controls.Add(cards, 0, 1);

            MaterialSurface serviceCard = CreateCard(new Padding(0, 0, 10, 0));
            TableLayoutPanel serviceLayout = CreateCardLayout();
            serviceCard.Controls.Add(serviceLayout);
            serviceLayout.Controls.Add(CaptionLabel("服务状态"), 0, 0);
            statusChip = new MaterialStatusChip();
            statusChip.ChipText = "已停止";
            statusChip.Tone = MaterialStatusTone.Stopped;
            statusChip.Margin = new Padding(0, 2, 0, 0);
            statusChip.Anchor = AnchorStyles.Left | AnchorStyles.Top;
            serviceLayout.Controls.Add(statusChip, 0, 1);
            cards.Controls.Add(serviceCard, 0, 0);

            MaterialSurface channelCard = CreateCard(new Padding(0, 0, 10, 0));
            TableLayoutPanel channelLayout = CreateCardLayout();
            channelCard.Controls.Add(channelLayout);
            channelLayout.Controls.Add(CaptionLabel("推送渠道"), 0, 0);
            channelValueLabel = new Label();
            channelValueLabel.Dock = DockStyle.Fill;
            channelValueLabel.TextAlign = ContentAlignment.MiddleLeft;
            channelValueLabel.AutoEllipsis = true;
            channelValueLabel.Font = new Font("Consolas", 9.5F, FontStyle.Bold, GraphicsUnit.Point);
            channelValueLabel.ForeColor = MaterialPalette.Primary;
            channelValueLabel.BackColor = Color.Transparent;
            channelLayout.Controls.Add(channelValueLabel, 0, 1);
            cards.Controls.Add(channelCard, 1, 0);

            MaterialSurface scheduleCard = CreateCard(new Padding(0));
            TableLayoutPanel scheduleLayout = CreateCardLayout();
            scheduleCard.Controls.Add(scheduleLayout);
            scheduleLayout.Controls.Add(CaptionLabel("轮询配置"), 0, 0);
            Panel scheduleValues = new Panel();
            scheduleValues.Dock = DockStyle.Fill;
            scheduleValues.BackColor = MaterialPalette.SurfaceLow;
            scheduleLayout.Controls.Add(scheduleValues, 0, 1);

            scheduleValueLabel = new Label();
            scheduleValueLabel.AutoSize = true;
            scheduleValueLabel.Location = new Point(0, 0);
            scheduleValueLabel.Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold, GraphicsUnit.Point);
            scheduleValueLabel.ForeColor = MaterialPalette.Primary;
            scheduleValueLabel.BackColor = Color.Transparent;
            scheduleValues.Controls.Add(scheduleValueLabel);

            configPathLabel = new Label();
            configPathLabel.AutoSize = false;
            configPathLabel.Anchor = AnchorStyles.Left | AnchorStyles.Right | AnchorStyles.Top;
            configPathLabel.Location = new Point(0, 25);
            configPathLabel.Height = 18;
            configPathLabel.AutoEllipsis = true;
            configPathLabel.Font = new Font("Microsoft YaHei UI", 7.8F, FontStyle.Regular, GraphicsUnit.Point);
            configPathLabel.ForeColor = MaterialPalette.OnSurfaceVariant;
            configPathLabel.BackColor = Color.Transparent;
            scheduleValues.Resize += delegate
            {
                configPathLabel.Width = Math.Max(10, scheduleValues.ClientSize.Width);
            };
            scheduleValues.Controls.Add(configPathLabel);
            cards.Controls.Add(scheduleCard, 2, 0);

            FlowLayoutPanel actions = new FlowLayoutPanel();
            actions.Dock = DockStyle.Fill;
            actions.BackColor = MaterialPalette.Background;
            actions.FlowDirection = FlowDirection.LeftToRight;
            actions.WrapContents = false;
            actions.Padding = new Padding(0, 10, 0, 0);
            actions.Margin = new Padding(0);
            root.Controls.Add(actions, 0, 2);

            startStopButton = CreateButton(
                "启动服务",
                MaterialButtonStyle.Filled,
                142,
                delegate { ToggleRuntime(); });
            actions.Controls.Add(startStopButton);

            checkNowButton = CreateButton(
                "立即检查",
                MaterialButtonStyle.Tonal,
                132,
                delegate { CheckNow(); });
            actions.Controls.Add(checkNowButton);

            MaterialButton configButton = CreateButton(
                "打开配置",
                MaterialButtonStyle.Tonal,
                120,
                delegate { OpenConfig(); });
            actions.Controls.Add(configButton);

            MaterialButton logsButton = CreateButton(
                "打开日志目录",
                MaterialButtonStyle.Outlined,
                142,
                delegate { OpenLogs(); });
            actions.Controls.Add(logsButton);

            MaterialButton clearButton = CreateButton(
                "清空窗口日志",
                MaterialButtonStyle.Outlined,
                142,
                delegate { logBox.Clear(); });
            actions.Controls.Add(clearButton);

            MaterialSurface logSurface = new MaterialSurface();
            logSurface.Dock = DockStyle.Fill;
            logSurface.Margin = new Padding(0, 4, 0, 0);
            logSurface.CornerRadius = 26;
            logSurface.BorderWidth = 1;
            logSurface.BorderColor = Color.FromArgb(72, 53, 46);
            logSurface.BackColor = MaterialPalette.LogSurface;
            root.Controls.Add(logSurface, 0, 3);

            TableLayoutPanel logLayout = new TableLayoutPanel();
            logLayout.Dock = DockStyle.Fill;
            logLayout.BackColor = MaterialPalette.LogSurface;
            logLayout.ColumnCount = 1;
            logLayout.RowCount = 2;
            logLayout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
            logLayout.RowStyles.Add(new RowStyle(SizeType.Absolute, 54F));
            logLayout.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
            logLayout.Padding = new Padding(0);
            logSurface.Controls.Add(logLayout);

            Panel logHeader = new Panel();
            logHeader.Dock = DockStyle.Fill;
            logHeader.BackColor = MaterialPalette.LogSurface;
            logHeader.Margin = new Padding(0);
            logLayout.Controls.Add(logHeader, 0, 0);

            Label logTitle = new Label();
            logTitle.AutoSize = true;
            logTitle.Text = "实时日志";
            logTitle.Font = new Font("Microsoft YaHei UI", 10F, FontStyle.Bold, GraphicsUnit.Point);
            logTitle.ForeColor = MaterialPalette.LogText;
            logTitle.BackColor = Color.Transparent;
            logTitle.Location = new Point(20, 16);
            logHeader.Controls.Add(logTitle);

            Label liveLabel = new Label();
            liveLabel.AutoSize = false;
            liveLabel.Text = "LIVE";
            liveLabel.TextAlign = ContentAlignment.MiddleRight;
            liveLabel.Anchor = AnchorStyles.Top | AnchorStyles.Right;
            liveLabel.Size = new Size(58, 22);
            liveLabel.Location = new Point(logHeader.Width - 78, 16);
            liveLabel.Font = new Font("Consolas", 8F, FontStyle.Bold, GraphicsUnit.Point);
            liveLabel.ForeColor = Color.FromArgb(183, 210, 184);
            liveLabel.BackColor = Color.Transparent;
            logHeader.Resize += delegate
            {
                liveLabel.Location = new Point(Math.Max(20, logHeader.ClientSize.Width - liveLabel.Width - 20), 16);
            };
            logHeader.Controls.Add(liveLabel);

            Panel logDivider = new Panel();
            logDivider.Dock = DockStyle.Bottom;
            logDivider.Height = 1;
            logDivider.BackColor = Color.FromArgb(77, 59, 51);
            logHeader.Controls.Add(logDivider);

            Panel logHost = new Panel();
            logHost.Dock = DockStyle.Fill;
            logHost.BackColor = MaterialPalette.LogSurface;
            logHost.Padding = new Padding(20, 12, 20, 18);
            logHost.Margin = new Padding(0);
            logLayout.Controls.Add(logHost, 0, 1);

            logBox = new RichTextBox();
            logBox.Dock = DockStyle.Fill;
            logBox.Margin = new Padding(0);
            logBox.BorderStyle = BorderStyle.None;
            logBox.BackColor = MaterialPalette.LogSurface;
            logBox.ForeColor = MaterialPalette.LogText;
            logBox.Font = new Font("Consolas", 9.5F, FontStyle.Regular, GraphicsUnit.Point);
            logBox.ReadOnly = true;
            logBox.WordWrap = false;
            logBox.DetectUrls = false;
            logBox.HideSelection = false;
            logHost.Controls.Add(logBox);

            footerLabel = new Label();
            footerLabel.Dock = DockStyle.Fill;
            footerLabel.TextAlign = ContentAlignment.MiddleLeft;
            footerLabel.ForeColor = MaterialPalette.OnSurfaceVariant;
            footerLabel.Font = new Font("Microsoft YaHei UI", 8F, FontStyle.Regular, GraphicsUnit.Point);
            footerLabel.Margin = new Padding(2, 6, 0, 0);
            root.Controls.Add(footerLabel, 0, 4);

            logger = new AppLogger();
            logger.EntryWritten += LoggerEntryWritten;
            LoadRecentLog();
            footerLabel.Text = "日志  " + Path.Combine(
                AppPaths.LogsDirectory,
                "manga-notice-" + DateTime.Now.ToString("yyyyMMdd") + ".log");

            LoadRuntimeFromDisk();
            UpdateRuntimeStatus();

            Shown += delegate
            {
                BeginInvoke(new Action(delegate { StartRuntime(); }));
            };
            FormClosing += delegate
            {
                closing = true;
                if (runtime != null) runtime.Stop();
            };
            FormClosed += delegate { logger.Dispose(); };
        }

        private bool LoadRuntimeFromDisk()
        {
            try
            {
                AppConfig config = AppConfig.LoadOrCreate(AppPaths.ConfigPath);
                runtime = new BotRuntime(config, logger);
                logger.Info("配置文件: " + AppPaths.ConfigPath);
                return true;
            }
            catch (Exception exception)
            {
                runtime = null;
                logger.Error("加载配置失败: " + exception.Message);
                MessageBox.Show(
                    "配置加载失败：\n" + exception.Message + "\n\n可点击“打开配置”修复后重新启动服务。",
                    "漫画更新提醒",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                return false;
            }
        }

        private static Panel BuildHeader(out Label protocolText)
        {
            Panel header = new Panel();
            header.Dock = DockStyle.Fill;
            header.BackColor = MaterialPalette.Background;

            MaterialSurface mark = new MaterialSurface();
            mark.Size = new Size(62, 62);
            mark.Location = new Point(0, 8);
            mark.CornerRadius = 21;
            mark.BackColor = MaterialPalette.PrimaryContainer;
            header.Controls.Add(mark);

            Label markText = new Label();
            markText.Dock = DockStyle.Fill;
            markText.Text = "漫";
            markText.TextAlign = ContentAlignment.MiddleCenter;
            markText.Font = new Font("Microsoft YaHei UI", 20F, FontStyle.Bold, GraphicsUnit.Point);
            markText.ForeColor = MaterialPalette.OnPrimaryContainer;
            markText.BackColor = Color.Transparent;
            mark.Controls.Add(markText);

            Label title = new Label();
            title.AutoSize = true;
            title.Text = "漫画更新提醒";
            title.Location = new Point(82, 4);
            title.Font = new Font("Microsoft YaHei UI", 23F, FontStyle.Bold, GraphicsUnit.Point);
            title.ForeColor = MaterialPalette.OnSurface;
            title.BackColor = Color.Transparent;
            header.Controls.Add(title);

            Label subtitle = new Label();
            subtitle.AutoSize = true;
            subtitle.Text = "夜頁漫畫更新自動推送控制台";
            subtitle.Location = new Point(85, 52);
            subtitle.Font = new Font("Microsoft YaHei UI", 9.5F, FontStyle.Regular, GraphicsUnit.Point);
            subtitle.ForeColor = MaterialPalette.OnSurfaceVariant;
            subtitle.BackColor = Color.Transparent;
            header.Controls.Add(subtitle);

            MaterialSurface protocol = new MaterialSurface();
            protocol.Anchor = AnchorStyles.Top | AnchorStyles.Right;
            protocol.Size = new Size(164, 32);
            protocol.Location = new Point(header.Width - 164, 16);
            protocol.CornerRadius = 16;
            protocol.BackColor = MaterialPalette.PrimaryContainer;

            protocolText = new Label();
            protocolText.Dock = DockStyle.Fill;
            protocolText.Text = "QQ 官方 HTTP";
            protocolText.TextAlign = ContentAlignment.MiddleCenter;
            protocolText.Font = new Font("Consolas", 8.5F, FontStyle.Bold, GraphicsUnit.Point);
            protocolText.ForeColor = MaterialPalette.Primary;
            protocolText.BackColor = Color.Transparent;
            protocol.Controls.Add(protocolText);
            header.Resize += delegate
            {
                protocol.Location = new Point(Math.Max(250, header.ClientSize.Width - protocol.Width), 16);
            };
            header.Controls.Add(protocol);

            return header;
        }

        private static MaterialSurface CreateCard(Padding margin)
        {
            MaterialSurface card = new MaterialSurface();
            card.Dock = DockStyle.Fill;
            card.Margin = margin;
            card.CornerRadius = 22;
            card.BorderWidth = 1;
            card.BorderColor = MaterialPalette.OutlineVariant;
            card.BackColor = MaterialPalette.SurfaceLow;
            card.Padding = new Padding(18, 10, 18, 12);
            return card;
        }

        private static TableLayoutPanel CreateCardLayout()
        {
            TableLayoutPanel layout = new TableLayoutPanel();
            layout.Dock = DockStyle.Fill;
            layout.BackColor = MaterialPalette.SurfaceLow;
            layout.ColumnCount = 1;
            layout.RowCount = 2;
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 30F));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
            layout.Padding = new Padding(0);
            return layout;
        }

        private static Label CaptionLabel(string text)
        {
            Label label = new Label();
            label.Dock = DockStyle.Fill;
            label.Text = text;
            label.TextAlign = ContentAlignment.MiddleLeft;
            label.Font = new Font("Microsoft YaHei UI", 8.5F, FontStyle.Bold, GraphicsUnit.Point);
            label.ForeColor = MaterialPalette.OnSurfaceVariant;
            label.BackColor = Color.Transparent;
            return label;
        }

        private static MaterialButton CreateButton(
            string text,
            MaterialButtonStyle style,
            int width,
            EventHandler clickHandler)
        {
            MaterialButton button = new MaterialButton();
            button.Text = text;
            button.ButtonStyle = style;
            button.Size = new Size(width, 42);
            button.Margin = new Padding(0, 0, 10, 0);
            button.Click += clickHandler;
            return button;
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int captionColor = ColorTranslator.ToWin32(MaterialPalette.Caption);
            int captionText = ColorTranslator.ToWin32(Color.White);
            DwmSetWindowAttribute(Handle, 35, ref captionColor, sizeof(int));
            DwmSetWindowAttribute(Handle, 36, ref captionText, sizeof(int));
        }

        private void ToggleRuntime()
        {
            if (runtime != null && runtime.IsRunning) StopRuntime();
            else StartRuntime();
        }

        private void StartRuntime()
        {
            if (runtime != null && runtime.IsRunning) return;
            startStopButton.Enabled = false;
            try
            {
                if (!LoadRuntimeFromDisk())
                {
                    return;
                }
                runtime.Start();
            }
            catch (Exception exception)
            {
                logger.Error("服务启动失败: " + exception.Message);
                MessageBox.Show(
                    "服务启动失败：\n" + exception.Message,
                    "漫画更新提醒",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
            finally
            {
                startStopButton.Enabled = true;
                UpdateRuntimeStatus();
            }
        }

        private void StopRuntime()
        {
            if (runtime == null || !runtime.IsRunning) return;
            startStopButton.Enabled = false;
            try { runtime.Stop(); }
            finally
            {
                startStopButton.Enabled = true;
                UpdateRuntimeStatus();
            }
        }

        private void CheckNow()
        {
            if (runtime == null || !runtime.IsRunning) return;
            if (runtime.TriggerCheckNow())
            {
                logger.Info("已触发手动漫画更新检查。");
            }
            else
            {
                logger.Info("当前已有检查正在执行，请稍候。");
            }
        }

        private void UpdateRuntimeStatus()
        {
            if (runtime != null && runtime.IsRunning)
            {
                statusChip.ChipText = "运行中";
                statusChip.Tone = MaterialStatusTone.Running;
                startStopButton.Text = "停止服务";
                startStopButton.ButtonStyle = MaterialButtonStyle.DangerTonal;
                checkNowButton.Enabled = true;
            }
            else
            {
                statusChip.ChipText = runtime == null ? "配置错误" : "已停止";
                statusChip.Tone = runtime == null ? MaterialStatusTone.Error : MaterialStatusTone.Stopped;
                startStopButton.Text = "启动服务";
                startStopButton.ButtonStyle = MaterialButtonStyle.Filled;
                checkNowButton.Enabled = false;
            }

            if (runtime != null)
            {
                protocolTextLabel.Text = runtime.ProtocolBadge;
                channelValueLabel.Text = runtime.ChannelSummary;
                scheduleValueLabel.Text = runtime.ScheduleSummary;
                scheduleValueLabel.ForeColor = MaterialPalette.Primary;
                configPathLabel.Text = AppPaths.ConfigPath;
            }
            else
            {
                protocolTextLabel.Text = "配置错误";
                channelValueLabel.Text = "未加载";
                scheduleValueLabel.Text = "配置不可用";
                scheduleValueLabel.ForeColor = MaterialPalette.Error;
                configPathLabel.Text = AppPaths.ConfigPath;
            }
        }

        private void OpenConfig()
        {
            try
            {
                if (!File.Exists(AppPaths.ConfigPath)) AppConfig.CreateDefault().Save(AppPaths.ConfigPath);
                Process.Start(new ProcessStartInfo("notepad.exe", "\"" + AppPaths.ConfigPath + "\"")
                {
                    UseShellExecute = true
                });
            }
            catch (Exception exception)
            {
                logger.Error("打开配置失败: " + exception.Message);
                MessageBox.Show("无法打开配置文件：\n" + exception.Message, "漫画更新提醒");
            }
        }

        private void OpenLogs()
        {
            try
            {
                Directory.CreateDirectory(AppPaths.LogsDirectory);
                Process.Start(new ProcessStartInfo("explorer.exe", "\"" + AppPaths.LogsDirectory + "\"")
                {
                    UseShellExecute = true
                });
            }
            catch (Exception exception)
            {
                logger.Error("打开日志目录失败: " + exception.Message);
                MessageBox.Show("无法打开日志目录：\n" + exception.Message, "漫画更新提醒");
            }
        }

        private void LoadRecentLog()
        {
            try
            {
                string path = Path.Combine(
                    AppPaths.LogsDirectory,
                    "manga-notice-" + DateTime.Now.ToString("yyyyMMdd") + ".log");
                if (!File.Exists(path)) return;
                string[] lines = File.ReadAllLines(path);
                int start = Math.Max(0, lines.Length - 300);
                for (int i = start; i < lines.Length; i++)
                {
                    AppendLogLine(lines[i], MaterialPalette.LogMuted);
                }
            }
            catch
            {
            }
        }

        private void LoggerEntryWritten(LogEntry entry)
        {
            if (closing || IsDisposed) return;
            if (InvokeRequired)
            {
                try { BeginInvoke(new Action<LogEntry>(LoggerEntryWritten), entry); }
                catch { }
                return;
            }

            string line = string.Format(
                "{0:yyyy-MM-dd HH:mm:ss.fff}  {1,-5}  {2}",
                entry.Timestamp,
                entry.Level,
                entry.Message);
            AppendLogLine(line, LogColor(entry.Level));
        }

        private void AppendLogLine(string line, Color color)
        {
            if (logBox.IsDisposed) return;
            if (logBox.TextLength > 800000)
            {
                logBox.Select(0, 200000);
                logBox.SelectedText = "";
            }
            logBox.SelectionStart = logBox.TextLength;
            logBox.SelectionLength = 0;
            logBox.SelectionColor = color;
            logBox.AppendText(line + Environment.NewLine);
            logBox.SelectionColor = logBox.ForeColor;
            logBox.SelectionStart = logBox.TextLength;
            logBox.ScrollToCaret();
        }

        private static Color LogColor(string level)
        {
            if (level == "ERROR") return Color.FromArgb(255, 180, 171);
            if (level == "WARN") return Color.FromArgb(245, 198, 139);
            if (level == "DEBUG") return Color.FromArgb(177, 157, 147);
            return MaterialPalette.LogText;
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(
            IntPtr windowHandle,
            int attribute,
            ref int attributeValue,
            int attributeSize);
    }
}
