//! Standalone MCP stdio bridge binary (`xc-circuit-mcp`).
//!
//! Running the MCP server in its own tiny binary avoids locking `xc-circuit.exe`
//! on Windows during updates or development rebuilds.

fn main() {
    std::process::exit(circuit_mcp::stdio::run());
}
