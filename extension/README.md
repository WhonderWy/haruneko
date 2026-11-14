# HakuNeko Assistant Firefox Extension

A Firefox extension that allows you to send manga chapter URLs from your browser to your HakuNeko instance with one click.

## Installation

1. Open Firefox and navigate to `about:debugging`
2. Click "This Firefox" tab
3. Click "Load Temporary Add-on..."
4. Navigate to the `extension/` directory and select `manifest.json`

## Configuration

1. Click the HakuNeko Assistant icon in your toolbar
2. Enter your HakuNeko instance settings:
   - **Host**: `localhost` (or your HakuNeko server's address)
   - **Port**: The RPC port configured in HakuNeko settings (default: 27544)
   - **Token**: The RPC secret configured in HakuNeko settings (default: `Connection#Secret`)
3. Click "Save Settings"
4. Click "Test Connection" to verify

## Usage

1. Navigate to a manga chapter page in your browser
2. A floating "Open in HakuNeko" button will appear in the bottom-right corner
3. Click the button to send the chapter URL to your HakuNeko instance
4. HakuNeko will open the chapter and you can download it

## Requirements

- HakuNeko must be running with RPC enabled
- The RPC port and secret must match between HakuNeko and the extension

## How It Works

The extension uses HTTP POST to communicate with HakuNeko's RPC server. When you click the "Open in HakuNeko" button, the extension sends the current page URL to HakuNeko via the `LoadMediaContainerFromURL` RPC method.