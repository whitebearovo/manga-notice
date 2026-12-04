using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace MangaNotice
{
    internal static class MaterialPalette
    {
        public static readonly Color Background = Color.FromArgb(255, 248, 245);
        public static readonly Color Surface = Color.FromArgb(255, 248, 245);
        public static readonly Color SurfaceLow = Color.FromArgb(255, 241, 235);
        public static readonly Color SurfaceContainer = Color.FromArgb(246, 232, 224);
        public static readonly Color SurfaceHigh = Color.FromArgb(240, 225, 217);
        public static readonly Color Primary = Color.FromArgb(109, 76, 65);
        public static readonly Color OnPrimary = Color.FromArgb(255, 255, 255);
        public static readonly Color PrimaryContainer = Color.FromArgb(244, 220, 209);
        public static readonly Color OnPrimaryContainer = Color.FromArgb(42, 20, 12);
        public static readonly Color Secondary = Color.FromArgb(108, 90, 82);
        public static readonly Color SecondaryContainer = Color.FromArgb(241, 222, 213);
        public static readonly Color OnSecondaryContainer = Color.FromArgb(38, 26, 21);
        public static readonly Color Error = Color.FromArgb(186, 26, 26);
        public static readonly Color ErrorContainer = Color.FromArgb(255, 218, 214);
        public static readonly Color OnErrorContainer = Color.FromArgb(65, 0, 2);
        public static readonly Color OnSurface = Color.FromArgb(33, 26, 23);
        public static readonly Color OnSurfaceVariant = Color.FromArgb(83, 68, 61);
        public static readonly Color Outline = Color.FromArgb(137, 113, 104);
        public static readonly Color OutlineVariant = Color.FromArgb(218, 196, 186);
        public static readonly Color LogSurface = Color.FromArgb(36, 27, 24);
        public static readonly Color LogSurfaceHigh = Color.FromArgb(51, 39, 34);
        public static readonly Color LogText = Color.FromArgb(242, 226, 217);
        public static readonly Color LogMuted = Color.FromArgb(201, 184, 175);
        public static readonly Color RunningContainer = Color.FromArgb(220, 234, 215);
        public static readonly Color RunningText = Color.FromArgb(31, 77, 37);
        public static readonly Color RunningDot = Color.FromArgb(62, 123, 69);
        public static readonly Color StoppedContainer = Color.FromArgb(243, 225, 216);
        public static readonly Color StoppedText = Color.FromArgb(91, 68, 57);
        public static readonly Color StoppedDot = Color.FromArgb(138, 106, 90);
        public static readonly Color Caption = Color.FromArgb(88, 60, 49);

        public static Color Mix(Color first, Color second, double amount)
        {
            double clamped = Math.Max(0, Math.Min(1, amount));
            return Color.FromArgb(
                (int)Math.Round(first.R + (second.R - first.R) * clamped),
                (int)Math.Round(first.G + (second.G - first.G) * clamped),
                (int)Math.Round(first.B + (second.B - first.B) * clamped));
        }

        public static GraphicsPath RoundedPath(Rectangle bounds, int radius)
        {
            GraphicsPath path = new GraphicsPath();
            int diameter = Math.Max(1, Math.Min(radius * 2, Math.Min(bounds.Width, bounds.Height)));
            Rectangle arc = new Rectangle(bounds.X, bounds.Y, diameter, diameter);
            path.AddArc(arc, 180, 90);
            arc.X = bounds.Right - diameter;
            path.AddArc(arc, 270, 90);
            arc.Y = bounds.Bottom - diameter;
            path.AddArc(arc, 0, 90);
            arc.X = bounds.Left;
            path.AddArc(arc, 90, 90);
            path.CloseFigure();
            return path;
        }
    }

    internal enum MaterialButtonStyle
    {
        Filled,
        Tonal,
        Outlined,
        DangerTonal
    }

    internal sealed class MaterialButton : Button
    {
        private MaterialButtonStyle buttonStyle = MaterialButtonStyle.Tonal;
        private bool hovering;
        private bool pressing;

        public MaterialButton()
        {
            SetStyle(
                ControlStyles.UserPaint |
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw,
                true);
            FlatStyle = FlatStyle.Flat;
            FlatAppearance.BorderSize = 0;
            UseVisualStyleBackColor = false;
            BackColor = MaterialPalette.Background;
            Cursor = Cursors.Hand;
            Height = 42;
            Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold, GraphicsUnit.Point);
            CornerRadius = 21;
            ApplyStyleColors();
        }

        public int CornerRadius { get; set; }

        public MaterialButtonStyle ButtonStyle
        {
            get { return buttonStyle; }
            set
            {
                buttonStyle = value;
                ApplyStyleColors();
                Invalidate();
            }
        }

        private void ApplyStyleColors()
        {
            if (buttonStyle == MaterialButtonStyle.Filled)
            {
                ForeColor = MaterialPalette.OnPrimary;
            }
            else if (buttonStyle == MaterialButtonStyle.Tonal)
            {
                ForeColor = MaterialPalette.OnPrimaryContainer;
            }
            else if (buttonStyle == MaterialButtonStyle.Outlined)
            {
                ForeColor = MaterialPalette.Primary;
            }
            else
            {
                ForeColor = MaterialPalette.OnErrorContainer;
            }
        }

        private Color CurrentFill()
        {
            Color baseColor;
            if (buttonStyle == MaterialButtonStyle.Filled) baseColor = MaterialPalette.Primary;
            else if (buttonStyle == MaterialButtonStyle.Tonal) baseColor = MaterialPalette.PrimaryContainer;
            else if (buttonStyle == MaterialButtonStyle.Outlined) baseColor = MaterialPalette.Surface;
            else baseColor = MaterialPalette.ErrorContainer;

            if (!Enabled) return MaterialPalette.Mix(baseColor, MaterialPalette.Surface, 0.58);
            if (pressing) return MaterialPalette.Mix(baseColor, Color.Black, 0.10);
            if (hovering)
            {
                return MaterialPalette.Mix(
                    baseColor,
                    buttonStyle == MaterialButtonStyle.Filled ? Color.White : Color.Black,
                    buttonStyle == MaterialButtonStyle.Filled ? 0.08 : 0.04);
            }
            return baseColor;
        }

        protected override void OnMouseEnter(EventArgs e)
        {
            hovering = true;
            Invalidate();
            base.OnMouseEnter(e);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            hovering = false;
            pressing = false;
            Invalidate();
            base.OnMouseLeave(e);
        }

        protected override void OnMouseDown(MouseEventArgs mevent)
        {
            pressing = true;
            Invalidate();
            base.OnMouseDown(mevent);
        }

        protected override void OnMouseUp(MouseEventArgs mevent)
        {
            pressing = false;
            Invalidate();
            base.OnMouseUp(mevent);
        }

        protected override void OnEnabledChanged(EventArgs e)
        {
            Invalidate();
            base.OnEnabledChanged(e);
        }

        protected override void OnGotFocus(EventArgs e)
        {
            Invalidate();
            base.OnGotFocus(e);
        }

        protected override void OnLostFocus(EventArgs e)
        {
            Invalidate();
            base.OnLostFocus(e);
        }

        protected override void OnPaint(PaintEventArgs pevent)
        {
            Graphics graphics = pevent.Graphics;
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            graphics.Clear(MaterialPalette.Background);

            Rectangle bounds = new Rectangle(1, 1, Width - 3, Height - 3);
            using (GraphicsPath path = MaterialPalette.RoundedPath(bounds, CornerRadius))
            using (SolidBrush fill = new SolidBrush(CurrentFill()))
            {
                graphics.FillPath(fill, path);
                if (buttonStyle == MaterialButtonStyle.Outlined)
                {
                    using (Pen border = new Pen(MaterialPalette.OutlineVariant, 1F))
                    {
                        graphics.DrawPath(border, path);
                    }
                }
                if (Focused && ShowFocusCues)
                {
                    Rectangle focusBounds = Rectangle.Inflate(bounds, -3, -3);
                    using (GraphicsPath focusPath = MaterialPalette.RoundedPath(focusBounds, Math.Max(2, CornerRadius - 3)))
                    using (Pen focusPen = new Pen(MaterialPalette.OnPrimaryContainer, 1F))
                    {
                        focusPen.DashStyle = DashStyle.Dot;
                        graphics.DrawPath(focusPen, focusPath);
                    }
                }
            }

            TextRenderer.DrawText(
                graphics,
                Text,
                Font,
                ClientRectangle,
                ForeColor,
                TextFormatFlags.HorizontalCenter |
                TextFormatFlags.VerticalCenter |
                TextFormatFlags.EndEllipsis |
                TextFormatFlags.NoPrefix);
        }
    }

    internal sealed class MaterialSurface : Panel
    {
        public MaterialSurface()
        {
            SetStyle(
                ControlStyles.UserPaint |
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw |
                ControlStyles.SupportsTransparentBackColor,
                true);
            CornerRadius = 24;
            BorderWidth = 0;
            BorderColor = MaterialPalette.OutlineVariant;
            BackColor = MaterialPalette.SurfaceLow;
        }

        public int CornerRadius { get; set; }
        public int BorderWidth { get; set; }
        public Color BorderColor { get; set; }

        protected override void OnResize(EventArgs eventargs)
        {
            base.OnResize(eventargs);
            if (Width > 0 && Height > 0)
            {
                using (GraphicsPath path = MaterialPalette.RoundedPath(
                    new Rectangle(0, 0, Width, Height),
                    CornerRadius))
                {
                    Region oldRegion = Region;
                    Region = new Region(path);
                    if (oldRegion != null) oldRegion.Dispose();
                }
            }
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            e.Graphics.Clear(Parent == null ? MaterialPalette.Background : Parent.BackColor);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics graphics = e.Graphics;
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            Rectangle bounds = new Rectangle(0, 0, Width - 1, Height - 1);
            using (GraphicsPath path = MaterialPalette.RoundedPath(bounds, CornerRadius))
            using (SolidBrush fill = new SolidBrush(BackColor))
            {
                graphics.FillPath(fill, path);
                if (BorderWidth > 0)
                {
                    using (Pen border = new Pen(BorderColor, BorderWidth))
                    {
                        graphics.DrawPath(border, path);
                    }
                }
            }
            base.OnPaint(e);
        }
    }

    internal enum MaterialStatusTone
    {
        Running,
        Stopped,
        Error
    }

    internal sealed class MaterialStatusChip : Control
    {
        private MaterialStatusTone tone = MaterialStatusTone.Stopped;
        private string chipText = "已停止";

        public MaterialStatusChip()
        {
            SetStyle(
                ControlStyles.UserPaint |
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw,
                true);
            Height = 32;
            Width = 104;
            Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold, GraphicsUnit.Point);
            TabStop = false;
        }

        public string ChipText
        {
            get { return chipText; }
            set
            {
                chipText = value ?? "";
                Text = chipText;
                Invalidate();
            }
        }

        public MaterialStatusTone Tone
        {
            get { return tone; }
            set
            {
                tone = value;
                Invalidate();
            }
        }

        private Color FillColor()
        {
            if (tone == MaterialStatusTone.Running) return MaterialPalette.RunningContainer;
            if (tone == MaterialStatusTone.Error) return MaterialPalette.ErrorContainer;
            return MaterialPalette.StoppedContainer;
        }

        private Color TextColor()
        {
            if (tone == MaterialStatusTone.Running) return MaterialPalette.RunningText;
            if (tone == MaterialStatusTone.Error) return MaterialPalette.OnErrorContainer;
            return MaterialPalette.StoppedText;
        }

        private Color DotColor()
        {
            if (tone == MaterialStatusTone.Running) return MaterialPalette.RunningDot;
            if (tone == MaterialStatusTone.Error) return MaterialPalette.Error;
            return MaterialPalette.StoppedDot;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            e.Graphics.Clear(Parent == null ? MaterialPalette.SurfaceLow : Parent.BackColor);
            using (GraphicsPath path = MaterialPalette.RoundedPath(
                new Rectangle(0, 0, Width - 1, Height - 1),
                Height / 2))
            using (SolidBrush fill = new SolidBrush(FillColor()))
            using (SolidBrush dot = new SolidBrush(DotColor()))
            {
                e.Graphics.FillPath(fill, path);
                e.Graphics.FillEllipse(dot, 13, Height / 2 - 4, 8, 8);
            }

            Rectangle textBounds = new Rectangle(28, 0, Width - 36, Height);
            TextRenderer.DrawText(
                e.Graphics,
                chipText,
                Font,
                textBounds,
                TextColor(),
                TextFormatFlags.Left |
                TextFormatFlags.VerticalCenter |
                TextFormatFlags.EndEllipsis |
                TextFormatFlags.NoPrefix);
        }
    }
}
