-- Wait for the user's configuration and startup plugins before claiming names.
local api, fn = vim.api, vim.fn
local function register()
  if fn.exists(':Pi') ~= 0 then
    return
  end

  api.nvim_create_user_command('Pi', function(opts)
    local selection
    if opts.range > 0 then
      local mode = fn.visualmode()
      local ok, region =
        pcall(require('pinvim.embedded').selection.read, 0, mode, { marks = true })
      if not ok or region.start ~= opts.line1 or region['end'] ~= opts.line2 then
        vim.notify(
          'Pi: invalid or oversized selection (500 lines, 64 KiB max)',
          vim.log.levels.WARN
        )
        return
      end
      region.file = fn.expand('%:t')
      selection = region
    end
    vim.rpcnotify(1, 'pinvim.editor.prompt', opts.args, selection)
  end, { nargs = '+', range = true, force = false, desc = 'Send to the associated Pi session' })

  -- The second colon can arrive as an IME commit after focus moves to the textarea.
  for _, key in ipairs({ ':', '：' }) do
    if fn.mapcheck(key, 'c') == '' and fn.maparg(key, 'c') == '' then
      vim.keymap.set('c', key, function()
        local line = fn.getcmdline()
        if
          fn.getcmdtype() == ':'
          and fn.getcmdpos() == #line + 1
          and (line == '' or line == "'<,'>")
        then
          return 'Pi '
        end
        return key
      end, { expr = true, unique = true, desc = 'Expand :: to :Pi' })
    end
  end
end

api.nvim_create_autocmd('VimEnter', { once = true, callback = register })
