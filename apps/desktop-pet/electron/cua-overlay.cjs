// Native UIA reports physical screen coordinates. Electron uses DIP, including negative origins.
function targetDisplay(screen, bounds) {
  if (bounds && [bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isFinite) &&
      bounds.width > 0 && bounds.height > 0) {
    const center = {x:Math.round(bounds.x + bounds.width / 2), y:Math.round(bounds.y + bounds.height / 2)};
    const dip = screen.screenToDipPoint ? screen.screenToDipPoint(center) : center;
    return screen.getDisplayNearestPoint(dip).bounds;
  }
  return screen.getPrimaryDisplay().bounds;
}
module.exports = {targetDisplay};