    function UpdateChannelControl({ onChange }) {
      const [channel, setChannel] = useState('release')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      useEffect(() => { jget('/update/channel').then(value => setChannel(value.channel)).catch(value => setError(value.message)) }, [])
      return h('div', null,
        h('label', null, S('更新通道'), h('select', { value: channel, disabled: busy, onChange: async event => {
          setBusy(true)
          try { const value = await jpost('/update/channel', { channel: event.target.value }); setChannel(value.channel); setError(''); onChange?.() }
          catch (value) { setError(value.message) }
          finally { setBusy(false) }
        } }, h('option', { value: 'release' }, 'release'), h('option', { value: 'beta' }, 'beta'))),
        error ? h('p', { role: 'alert' }, error) : null)
    }
