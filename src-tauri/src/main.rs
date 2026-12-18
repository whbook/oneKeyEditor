// 在 Windows 的发布版本中隐藏控制台窗口。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    onekeyeditor_lib::run();
}
