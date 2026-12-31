<script lang="ts">
  const paths = {
    game: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18M7 14h3m4 0h3M7 17h3',
    home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z',
    schedule:
      'M8 3v4m8-4v4M3 10h18M6 5h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zm6 8v3l2 1',
    config: 'M4 6h10m4 0h2M4 12h4m4 0h8M4 18h12m4 0h1M14 4v4M8 10v4m8 2v4',
    settings:
      'M10 3h4l.7 2.5 2 .9 2.4-1 2 3.5-2 1.7v2.8l2 1.7-2 3.5-2.4-1-2 .9L14 21h-4l-.7-2.5-2-.9-2.4 1-2-3.5 2-1.7v-2.8l-2-1.7 2-3.5 2.4 1 2-.9zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
    plugins:
      'M4 5h5a2.5 2.5 0 0 1 5 0h5a1 1 0 0 1 1 1v5a2.5 2.5 0 0 1 0 5v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4a3 3 0 0 0 0-6V6a1 1 0 0 1 1-1z',
    advanced:
      'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm3 4 3 3-3 3m6 0h4',
    update:
      'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0zM9.2 9a2.8 2.8 0 1 1 4.6 2.1c-1 .8-1.8 1.2-1.8 2.9m0 3h.01',
    globe:
      'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0zM2 12h20m-10-10c3 3 4 6.3 4 10s-1 7-4 10c-3-3-4-6.3-4-10s1-7 4-10z',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    copy: 'M8 8h11a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2zm0 8H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v3',
    chevron: 'm9 5 7 7-7 7',
    check: 'm5 12 4 4L19 6',
    clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0zm-10-5v5l3 2',
    play: 'M8 5v14l11-7z',
    stop: 'M6 6h12v12H6z',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7',
    follow: 'M12 4v12m-5-5 5 5 5-5M5 20h14',
    eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    'eye-off':
      'm3 3 18 18M10.5 10.5a2.1 2.1 0 0 0 3 3M6.6 6.6C3.6 8.7 2 12 2 12s3.6 7 10 7c1.8 0 3.3-.5 4.6-1.2M10 5.2c.6-.1 1.3-.2 2-.2 6.4 0 10 7 10 7s-.7 1.4-2 2.9',
  };

  let { name, size = 16 }: { name: keyof typeof paths; size?: number } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={name === 'more' ? 3.5 : 1.7}
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d={paths[name]} />
</svg>
