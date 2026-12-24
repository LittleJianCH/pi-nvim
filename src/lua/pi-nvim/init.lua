-- Static sources from the plugin bundle, never editor or agent input.
local sources, remote = ...
local modules = {}
for name, source in pairs(sources) do
  modules[name] = assert(loadstring(source, '@pi-nvim/' .. name .. '.lua'))
end
modules.selection = modules.selection()
modules.theme = modules.theme()
package.loaded['pinvim.embedded'] = modules
modules.commands()

if remote then
  local uv = vim.uv
  local root = assert(uv.fs_realpath('.'))
  local sec, usec = uv.gettimeofday()
  return { root, sec * 1000 + usec / 1000 }
end
