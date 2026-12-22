
# Spirit Meter HUD

Production Singles and Match Dev Tool show a Spirit Meter card for each
participant. The UI projects Spirit, Spirit mode, and health from the match
snapshot into the meter below. `1`–`4` identifies the assigned controller
and `C` identifies the CPU. The display uses 29 levels and the `FINISHER`,
`DANGER`, and `LOSING IT` flash states.

<svg xmlns="http://www.w3.org/2000/svg" id="spirit-meter-hud" viewBox="0 0 1024 256">
	<path id="hudbg" d="M138.46 106.37h187.48l22.148-89.21h282.42v15.286h25.931l10.633-9.0683h118.91v-12.47h28.945v155.45h-10.988v56.277h-12.997v13.034h-32.84l-22.744-10.97h-160.08l-23.803 11.503h-367.37v9.439H43.275v-9.439h-14.12v-22.828l-15.711-4.365v-61.055h10.278v-53.499h100.38zm461.5 118.38h14.415l-9.156 11.748H590.39zm-20.021 0h14.411l-9.156 11.748h-14.825zm60.131 0h14.415l-9.156 11.748H630.5zm40.051 0h14.415l-9.156 11.748h-14.829zm40.051 0h14.414l-9.155 11.748h-14.829zm-100.18 0h14.415l-9.156 11.748h-14.77zm40.11 0h14.415l-9.156 11.748h-14.829zm40.051 0h14.415l-9.156 11.748h-14.77zM280.283 95.69h-17.897l11.401 10.656h18.43zm24.989 0h-17.957l11.402 10.656h18.488zm-74.901 0h-17.96l11.46 10.656h18.43zm-49.915 0h-17.961l11.461 10.656h18.43zm74.9 0H237.4l11.401 10.656h18.489zm-49.915 0h-17.957l11.402 10.656h18.43zm-49.916 0h-17.957l11.402 10.656h18.43zm-22.554 15.217 196.87.029h464.71v107.22h-12.997v12.975h-19.552l-22.743-10.912h-167.88l-23.808 11.444h-414.61c-.447-.185 0-120.75 0-120.75z" style="fill-rule:evenodd;fill:hsla(0, 0%, 100%, 1);stroke-width:1.0806"/>
	<text xml:space="preserve" id="name" x="800.5943" y="92.70726" style="fill:hsla(0, 0%, 0%, 1);font-family:Oxygen;font-size:38.902px;font-weight:bold;paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:5.6834">
		<tspan id="tspan-name" x="579.22113" y="92.70726" style="font-family:&quot;Press Start 2P&quot;;font-size:38.902px;font-weight:normal;stroke-width:5.6834;text-align:center;text-anchor:middle">NAME</tspan>
	</text>
	<text xml:space="preserve" id="controller" x="306.76303" y="211.50861" style="fill:hsla(0, 0%, 0%, 1);font-family:Oxygen;font-size:69.16px;font-weight:bold;paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:5.6834">
		<tspan id="tspan-controller" x="85.389786" y="211.50861" style="font-family:&quot;Press Start 2P&quot;;font-size:69.16px;font-weight:normal;stroke-width:5.6834;text-align:center;text-anchor:middle">#</tspan>
	</text>
	<path id="path49496" d="M133 110.91s.38464 121.19 0 120.75h414.58l23.808-11.445h167.88l22.743 10.912 19.552.00016v-12.975h12.997v-107.22z" style="fill-opacity:.45;fill:hsla(0, 0%, 100%, 1);paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:2.9387"/>
</svg>

Each character's Spirit Meter HUD consists of the Spirit Bar, the player's Controller Number (1, 2, 3, 4 or "C" if it is the computer/CPU playing), and the character's Display Name.  The font used in the HUD is `Press Start 2P` (see `https://fonts.google.com/specimen/Press+Start+2P`).  The `Display Name` font-size is 36pt.  The `Controller Number` font-size 64pt.

The HUD colors are chosen at random for each player/character, using all five colors before repeating any.  HUD colors may be white / `hsla(0, 0%, 100%, 1)`, teal-blue / `hsla(180, 100%, 50%, 1)`, magenta / `hsla(300, 100%, 50%, 1)`, orange / `hsla(33, 100%, 50%, 1)`, and green / `hsla(148, 100%, 50%, 1)`. The background-color of the HUD's Spirit Bar Area is always the matching color, but with 45% opacity.

See the following examples:

In this example, Player 1's HUD is `hsla(180, 100%, 50%, 1)`.  The background of the Spirit Bar Area is `hsla(180, 100%, 50%, 0.45)`.




<svg xmlns="http://www.w3.org/2000/svg" id="spirit-meter-hud" viewBox="0 0 1024 256">
	<path id="hudbg" d="M138.46 106.37h187.48l22.148-89.21h282.42v15.286h25.931l10.633-9.0683h118.91v-12.47h28.945v155.45h-10.988v56.277h-12.997v13.034h-32.84l-22.744-10.97h-160.08l-23.803 11.503h-367.37v9.439H43.275v-9.439h-14.12v-22.828l-15.711-4.365v-61.055h10.278v-53.499h100.38zm461.5 118.38h14.415l-9.156 11.748H590.39zm-20.021 0h14.411l-9.156 11.748h-14.825zm60.131 0h14.415l-9.156 11.748H630.5zm40.051 0h14.415l-9.156 11.748h-14.829zm40.051 0h14.414l-9.155 11.748h-14.829zm-100.18 0h14.415l-9.156 11.748h-14.77zm40.11 0h14.415l-9.156 11.748h-14.829zm40.051 0h14.415l-9.156 11.748h-14.77zM280.283 95.69h-17.897l11.401 10.656h18.43zm24.989 0h-17.957l11.402 10.656h18.488zm-74.901 0h-17.96l11.46 10.656h18.43zm-49.915 0h-17.961l11.461 10.656h18.43zm74.9 0H237.4l11.401 10.656h18.489zm-49.915 0h-17.957l11.402 10.656h18.43zm-49.916 0h-17.957l11.402 10.656h18.43zm-22.554 15.217 196.87.029h464.71v107.22h-12.997v12.975h-19.552l-22.743-10.912h-167.88l-23.808 11.444h-414.61c-.447-.185 0-120.75 0-120.75z" style="fill-rule:evenodd;fill:hsla(180, 100%, 50%, 1);stroke-width:1.0806"/>
	<text xml:space="preserve" id="name" x="800.5943" y="92.70726" style="fill:hsla(0, 0%, 0%, 1);font-family:Oxygen;font-size:38.902px;font-weight:bold;paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:5.6834">
		<tspan id="tspan-name" x="579.22113" y="92.70726" style="font-family:&quot;Press Start 2P&quot;;font-size:38.902px;font-weight:normal;stroke-width:5.6834;text-align:center;text-anchor:middle">AUSTIN</tspan>
	</text>
	<text xml:space="preserve" id="controller" x="306.76303" y="211.50861" style="fill:hsla(0, 0%, 0%, 1);font-family:Oxygen;font-size:69.16px;font-weight:bold;paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:5.6834">
		<tspan id="tspan-controller" x="85.389786" y="211.50861" style="font-family:&quot;Press Start 2P&quot;;font-size:69.16px;font-weight:normal;stroke-width:5.6834;text-align:center;text-anchor:middle">1</tspan>
	</text>
	<path id="path49496" d="M133 110.91s.38464 121.19 0 120.75h414.58l23.808-11.445h167.88l22.743 10.912 19.552.00016v-12.975h12.997v-107.22z" style="fill-opacity:.45;fill:hsla(180, 100%, 50%, 1);paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:2.9387"/>
</svg>

In this example, Player 2's HUD is `hsla(300, 100%, 50%, 1)`.  The background of the Spirit Bar Area is `hsla(200, 100%, 50%, 0.45)`.



<svg xmlns="http://www.w3.org/2000/svg" id="spirit-meter-hud" viewBox="0 0 1024 256">
	<path id="hudbg" d="M138.46 106.37h187.48l22.148-89.21h282.42v15.286h25.931l10.633-9.0683h118.91v-12.47h28.945v155.45h-10.988v56.277h-12.997v13.034h-32.84l-22.744-10.97h-160.08l-23.803 11.503h-367.37v9.439H43.275v-9.439h-14.12v-22.828l-15.711-4.365v-61.055h10.278v-53.499h100.38zm461.5 118.38h14.415l-9.156 11.748H590.39zm-20.021 0h14.411l-9.156 11.748h-14.825zm60.131 0h14.415l-9.156 11.748H630.5zm40.051 0h14.415l-9.156 11.748h-14.829zm40.051 0h14.414l-9.155 11.748h-14.829zm-100.18 0h14.415l-9.156 11.748h-14.77zm40.11 0h14.415l-9.156 11.748h-14.829zm40.051 0h14.415l-9.156 11.748h-14.77zM280.283 95.69h-17.897l11.401 10.656h18.43zm24.989 0h-17.957l11.402 10.656h18.488zm-74.901 0h-17.96l11.46 10.656h18.43zm-49.915 0h-17.961l11.461 10.656h18.43zm74.9 0H237.4l11.401 10.656h18.489zm-49.915 0h-17.957l11.402 10.656h18.43zm-49.916 0h-17.957l11.402 10.656h18.43zm-22.554 15.217 196.87.029h464.71v107.22h-12.997v12.975h-19.552l-22.743-10.912h-167.88l-23.808 11.444h-414.61c-.447-.185 0-120.75 0-120.75z" style="fill-rule:evenodd;fill:hsla(300, 100%, 50%, 1);stroke-width:1.0806"/>
	<text xml:space="preserve" id="name" x="800.5943" y="92.70726" style="fill:hsla(0, 0%, 0%, 1);font-family:Oxygen;font-size:38.902px;font-weight:bold;paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:5.6834">
		<tspan id="tspan-name" x="579.22113" y="92.70726" style="font-family:&quot;Press Start 2P&quot;;font-size:38.902px;font-weight:normal;stroke-width:5.6834;text-align:center;text-anchor:middle">ROCK</tspan>
	</text>
	<text xml:space="preserve" id="controller" x="306.76303" y="211.50861" style="fill:hsla(0, 0%, 0%, 1);font-family:Oxygen;font-size:69.16px;font-weight:bold;paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:5.6834">
		<tspan id="tspan-controller" x="85.389786" y="211.50861" style="font-family:&quot;Press Start 2P&quot;;font-size:69.16px;font-weight:normal;stroke-width:5.6834;text-align:center;text-anchor:middle">2</tspan>
	</text>
	<path id="path49496" d="M133 110.91s.38464 121.19 0 120.75h414.58l23.808-11.445h167.88l22.743 10.912 19.552.00016v-12.975h12.997v-107.22z" style="fill-opacity:.45;fill:hsla(300, 100%, 50%, 1);paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:2.9387"/>
</svg>

In this example, Player 3's HUD is `hsla(33, 100%, 50%, 1)`.  The background of the Spirit Bar Area is `hsla(33, 100%, 50%, 0.45)`.

<svg xmlns="http://www.w3.org/2000/svg" id="spirit-meter-hud" viewBox="0 0 1024 256">
	<path id="hudbg" d="M138.46 106.37h187.48l22.148-89.21h282.42v15.286h25.931l10.633-9.0683h118.91v-12.47h28.945v155.45h-10.988v56.277h-12.997v13.034h-32.84l-22.744-10.97h-160.08l-23.803 11.503h-367.37v9.439H43.275v-9.439h-14.12v-22.828l-15.711-4.365v-61.055h10.278v-53.499h100.38zm461.5 118.38h14.415l-9.156 11.748H590.39zm-20.021 0h14.411l-9.156 11.748h-14.825zm60.131 0h14.415l-9.156 11.748H630.5zm40.051 0h14.415l-9.156 11.748h-14.829zm40.051 0h14.414l-9.155 11.748h-14.829zm-100.18 0h14.415l-9.156 11.748h-14.77zm40.11 0h14.415l-9.156 11.748h-14.829zm40.051 0h14.415l-9.156 11.748h-14.77zM280.283 95.69h-17.897l11.401 10.656h18.43zm24.989 0h-17.957l11.402 10.656h18.488zm-74.901 0h-17.96l11.46 10.656h18.43zm-49.915 0h-17.961l11.461 10.656h18.43zm74.9 0H237.4l11.401 10.656h18.489zm-49.915 0h-17.957l11.402 10.656h18.43zm-49.916 0h-17.957l11.402 10.656h18.43zm-22.554 15.217 196.87.029h464.71v107.22h-12.997v12.975h-19.552l-22.743-10.912h-167.88l-23.808 11.444h-414.61c-.447-.185 0-120.75 0-120.75z" style="fill-rule:evenodd;fill:hsla(33, 100%, 50%, 1);stroke-width:1.0806"/>
	<text xml:space="preserve" id="name" x="800.5943" y="92.70726" style="fill:hsla(0, 0%, 0%, 1);font-family:Oxygen;font-size:38.902px;font-weight:bold;paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:5.6834">
		<tspan id="tspan-name" x="579.22113" y="92.70726" style="font-family:&quot;Press Start 2P&quot;;font-size:38.902px;font-weight:normal;stroke-width:5.6834;text-align:center;text-anchor:middle">KANE</tspan>
	</text>
	<text xml:space="preserve" id="controller" x="306.76303" y="211.50861" style="fill:hsla(0, 0%, 0%, 1);font-family:Oxygen;font-size:69.16px;font-weight:bold;paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:5.6834">
		<tspan id="tspan-controller" x="85.389786" y="211.50861" style="font-family:&quot;Press Start 2P&quot;;font-size:69.16px;font-weight:normal;stroke-width:5.6834;text-align:center;text-anchor:middle">3</tspan>
	</text>
	<path id="path49496" d="M133 110.91s.38464 121.19 0 120.75h414.58l23.808-11.445h167.88l22.743 10.912 19.552.00016v-12.975h12.997v-107.22z" style="fill-opacity:.45;fill:hsla(33, 100%, 50%, 1);paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:2.9387"/>
</svg>

In this example, Player 4's HUD is `hsla(148, 100%, 50%, 1)`.  The background of the Spirit Bar Area is `hsla(148, 100%, 50%, 0.45)`.

<svg xmlns="http://www.w3.org/2000/svg" id="spirit-meter-hud" viewBox="0 0 1024 256">
	<path id="hudbg" d="M138.46 106.37h187.48l22.148-89.21h282.42v15.286h25.931l10.633-9.0683h118.91v-12.47h28.945v155.45h-10.988v56.277h-12.997v13.034h-32.84l-22.744-10.97h-160.08l-23.803 11.503h-367.37v9.439H43.275v-9.439h-14.12v-22.828l-15.711-4.365v-61.055h10.278v-53.499h100.38zm461.5 118.38h14.415l-9.156 11.748H590.39zm-20.021 0h14.411l-9.156 11.748h-14.825zm60.131 0h14.415l-9.156 11.748H630.5zm40.051 0h14.415l-9.156 11.748h-14.829zm40.051 0h14.414l-9.155 11.748h-14.829zm-100.18 0h14.415l-9.156 11.748h-14.77zm40.11 0h14.415l-9.156 11.748h-14.829zm40.051 0h14.415l-9.156 11.748h-14.77zM280.283 95.69h-17.897l11.401 10.656h18.43zm24.989 0h-17.957l11.402 10.656h18.488zm-74.901 0h-17.96l11.46 10.656h18.43zm-49.915 0h-17.961l11.461 10.656h18.43zm74.9 0H237.4l11.401 10.656h18.489zm-49.915 0h-17.957l11.402 10.656h18.43zm-49.916 0h-17.957l11.402 10.656h18.43zm-22.554 15.217 196.87.029h464.71v107.22h-12.997v12.975h-19.552l-22.743-10.912h-167.88l-23.808 11.444h-414.61c-.447-.185 0-120.75 0-120.75z" style="fill-rule:evenodd;fill:hsla(148, 100%, 50%, 1);stroke-width:1.0806"/>
	<text xml:space="preserve" id="name" x="800.5943" y="92.70726" style="fill:hsla(0, 0%, 0%, 1);font-family:Oxygen;font-size:38.902px;font-weight:bold;paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:5.6834">
		<tspan id="tspan-name" x="579.22113" y="92.70726" style="font-family:&quot;Press Start 2P&quot;;font-size:38.902px;font-weight:normal;stroke-width:5.6834;text-align:center;text-anchor:middle">UNDERTAKER</tspan>
	</text>
	<text xml:space="preserve" id="controller" x="306.76303" y="211.50861" style="fill:hsla(0, 0%, 0%, 1);font-family:Oxygen;font-size:69.16px;font-weight:bold;paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:5.6834">
		<tspan id="tspan-controller" x="85.389786" y="211.50861" style="font-family:&quot;Press Start 2P&quot;;font-size:69.16px;font-weight:normal;stroke-width:5.6834;text-align:center;text-anchor:middle">4</tspan>
	</text>
	<path id="path49496" d="M133 110.91s.38464 121.19 0 120.75h414.58l23.808-11.445h167.88l22.743 10.912 19.552.00016v-12.975h12.997v-107.22z" style="fill-opacity:.45;fill:hsla(148, 100%, 50%, 1);paint-order:stroke fill markers;stroke-linejoin:bevel;stroke-width:2.9387"/>
</svg>


At the beginning of a match, each character's Spirit Bar fluctuates at between 44.8% and 50% of the total length of the Spirit Meter area, and the color is  `#67E504`.

There are a total of **19 distinct levels** from the starting green (44.8% to 50%) midpoint up to SPECIAL and **9 distinct levels** starting green (44.8% to 50%) midpoint down to danger. Here's the full table:

| Lvl | Color Name             | Hex       | Top %     | Bottom %  |
| --- | ---------------------- | --------- | --------- | --------- |
| -10 | LOSING IT              | N/A       | N/A       | N/A       |
| -9  | **DANGER**             | N/A       | N/A       | N/A       |
| -8  | Deep Blue              | `#0029f0` | **14.1%** | **7.6%**  |
| -7  | Blue                   | `#0338f3` | **14.1%** | **8.9%**  |
| -6  | Blue-Teal              | `#017fd9` | **20.3%** | **13.9%** |
| -5  | Cyan                   | `#03acbc` | **26.0%** | **19.5%** |
| -4  | Teal                   | `#00cd95` | **31.6%** | **26.4%** |
| -3  | Green-Cyan             | `#04eb62` | **38.4%** | **31.9%** |
| -2  | Bright Green           | `#30fb02` | **43.7%** | **38.7%** |
| -1  | Medium Green           | `#68e803` | 50.0%     | **46.1%** |
| 1   | Green (start)          | `#67E504` | 50.0%     | 44.8%     |
| 2   | Yellow-Green 1         | `#74DE01` | 53.8%     | 46.1%     |
| 3   | Yellow-Green 2         | `#7FD801` | 55.0%     | 48.6%     |
| 4   | Yellow-Green 3         | `#8ED101` | 57.5%     | 49.8%     |
| 5   | Yellow 1               | `#99C600` | 58.7%     | 53.5%     |
| 6   | Yellow 2               | `#A2C101` | 62.5%     | 54.7%     |
| 7   | Dark Yellow            | `#AABA00` | 63.7%     | 57.2%     |
| 8   | Gold                   | `#B4AF00` | 64.9%     | 58.4%     |
| 9   | Dark Gold              | `#BCA500` | 67.4%     | 63.6%     |
| 10  | Orange-Gold            | `#C3A000` | 71.5%     | 66.2%     |
| 11  | Orange                 | `#CE9200` | 73.0%     | 66.6%     |
| 12  | Deep Orange            | `#D48601` | 75.6%     | 67.8%     |
| 13  | Burnt Orange           | `#DC7900` | 76.8%     | 71.7%     |
| 14  | Red-Orange 1           | `#E16C01` | 78.1%     | 73.1%     |
| 15  | Red-Orange 2           | `#E95C00` | 82.2%     | 75.8%     |
| 16  | Vermillion             | `#F14800` | 84.8%     | 75.8%     |
| 17  | Red                    | `#F72E00` | 86.2%     | 79.6%     |
| 18  | Deep Red               | `#F91F00` | 86.1%     | 79.6%     |
| 19  | **FINISHER / SPECIAL** | N/A       | N/A       | N/A       |

For the `FINISHER`, `DANGER`, or `LOSING IT` levels, the meter shows the word flashing on the screen.  The `font-family` is `Bungee`.  

See HTML snippets below:


```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Document</title>

  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Bungee&display=swap" rel="stylesheet">

  <style>
  body {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 16px;
  }

  /* ---------- Shared flashing-title base ---------- */
  .flashing {
    display: inline-block;
    padding: 6px 10px 8px 6px; /* room for the shadows */
  }

  .flashing span {
    display: block;
    font-family: "Bungee", sans-serif;
    font-size: 64px;
    font-weight: 400;
    line-height: 1;
    letter-spacing: -4px;
    white-space: nowrap;

    background-image: var(--g-main);
    color: transparent;
    background-clip: text;
    -webkit-background-clip: text;

    /* step-end = every keyframe snaps and holds: the flashingy, frame-by-frame feel */
    animation: flashing-cycle 3.667s step-end infinite;
  }

  /* One keyframe set drives every theme; each theme supplies its own colours */
  @keyframes flashing-cycle {
    0%   { background-image: var(--g-main);   filter: drop-shadow(3px 3px 0 var(--s-alt)) drop-shadow(-2px -2px 0 var(--s-alt)); }
    5%   { background-image: var(--g-main);   filter: drop-shadow(4px 2px 0 var(--s-alt)) drop-shadow(-1px -2px 0 var(--s-alt)); }
    11%  { background-image: var(--g-light);  filter: drop-shadow(2px 2px 0 var(--s-main)); }
    16%  { background-image: var(--g-light);  filter: drop-shadow(3px 3px 0 var(--s-main)) drop-shadow(3px 2px 0 var(--s-main)); }
    21%  { background-image: var(--g-main);   filter: none; }
    26%  { background-image: var(--g-main);   filter: drop-shadow(-4px 0 0 var(--s-split)) drop-shadow(4px 3px 0 var(--s-alt)); }
    32%  { background-image: var(--g-vert);   filter: drop-shadow(3px 4px 0 var(--s-main)); }
    38%  { background-image: var(--g-vert);   filter: drop-shadow(2px 2px 0 var(--s-main)) drop-shadow(3px 2px 0 var(--s-main)); }
    43%  { background-image: var(--g-center); filter: none; }
    47%  { background-image: var(--g-center); filter: drop-shadow(3px 3px 0 var(--s-alt)) drop-shadow(-2px 2px 0 var(--s-mid)); }
    53%  { background-image: var(--g-vert);   filter: none; }
    58%  { background-image: var(--g-vert);   filter: drop-shadow(2px 2px 0 var(--s-main)); }
    66%  { background-image: var(--g-vert);   filter: drop-shadow(3px 3px 0 var(--s-main)) drop-shadow(2px 2px 0 var(--s-main)); }
    74%  { background-image: var(--g-vert);   filter: drop-shadow(4px 2px 0 var(--s-main)); }
    80%  { background-image: var(--g-hot);    filter: drop-shadow(3px 3px 0 var(--s-main)); }
    86%  { background-image: var(--g-light);  filter: drop-shadow(-2px -2px 0 var(--s-mid)) drop-shadow(4px 4px 0 var(--s-main)); }
    93%  { background-image: var(--g-flat);   filter: none; }
    100% { background-image: var(--g-flat);   filter: none; }
  }

  @media (prefers-reduced-motion: reduce) {
    .flashing span {
      animation: none;
      filter: drop-shadow(3px 3px 0 var(--s-alt));
    }
  }

  /* ---------- Themes ---------- */

  /* FINISHER — reds, oranges, gold */
  .finisher {
    --g-main:   linear-gradient(90deg, hsl(2, 90%, 54%), hsl(14, 95%, 56%) 50%, hsl(24, 100%, 60%));
    --g-light:  linear-gradient(90deg, hsl(45, 100%, 62%), hsl(34, 100%, 58%) 50%, hsl(18, 95%, 56%));
    --g-vert:   linear-gradient(180deg, hsl(46, 100%, 62%), hsl(30, 100%, 56%));
    --g-center: linear-gradient(90deg, hsl(22, 100%, 58%), hsl(2, 90%, 54%) 50%, hsl(22, 100%, 58%));
    --g-hot:    linear-gradient(90deg, hsl(0, 100%, 50%), hsl(16, 100%, 54%) 50%, hsl(46, 100%, 62%));
    --g-flat:   linear-gradient(90deg, hsl(4, 88%, 55%), hsl(8, 90%, 56%));
    --s-main:  hsl(4, 90%, 60%);
    --s-alt:   hsl(46, 100%, 60%);
    --s-mid:   hsl(24, 100%, 56%);
    --s-split: hsl(180, 100%, 50%);
  }

  /* DANGER — cool blues and greens */
  .danger {
    --g-main:   linear-gradient(90deg, hsl(210, 90%, 48%), hsl(190, 90%, 46%) 50%, hsl(165, 80%, 44%));
    --g-light:  linear-gradient(90deg, hsl(150, 85%, 55%), hsl(170, 85%, 50%) 50%, hsl(195, 90%, 50%));
    --g-vert:   linear-gradient(180deg, hsl(155, 90%, 58%), hsl(185, 90%, 45%));
    --g-center: linear-gradient(90deg, hsl(175, 85%, 46%), hsl(212, 90%, 48%) 50%, hsl(175, 85%, 46%));
    --g-hot:    linear-gradient(90deg, hsl(220, 100%, 45%), hsl(195, 100%, 48%) 50%, hsl(140, 90%, 55%));
    --g-flat:   linear-gradient(90deg, hsl(205, 85%, 46%), hsl(198, 88%, 47%));
    --s-main:  hsl(215, 85%, 38%);
    --s-alt:   hsl(150, 90%, 55%);
    --s-mid:   hsl(180, 90%, 45%);
    --s-split: hsl(195, 100%, 62%);
  }
  .danger span { animation-delay: -1.2s; }

  /* LOSING IT — deep purples and blues */
  .losing-it {
    --g-main:   linear-gradient(90deg, hsl(275, 75%, 38%), hsl(255, 70%, 45%) 50%, hsl(230, 80%, 50%));
    --g-light:  linear-gradient(90deg, hsl(285, 70%, 58%), hsl(260, 70%, 55%) 50%, hsl(230, 80%, 52%));
    --g-vert:   linear-gradient(180deg, hsl(280, 70%, 60%), hsl(250, 75%, 40%));
    --g-center: linear-gradient(90deg, hsl(230, 80%, 50%), hsl(280, 80%, 36%) 50%, hsl(230, 80%, 50%));
    --g-hot:    linear-gradient(90deg, hsl(290, 90%, 32%), hsl(260, 85%, 45%) 50%, hsl(215, 90%, 55%));
    --g-flat:   linear-gradient(90deg, hsl(268, 70%, 40%), hsl(262, 72%, 42%));
    --s-main:  hsl(250, 80%, 25%);
    --s-alt:   hsl(220, 90%, 58%);
    --s-mid:   hsl(290, 70%, 50%);
    --s-split: hsl(315, 90%, 60%);
  }
  .losing-it span { animation-delay: -2.4s; }
  </style>

</head>
<body>
  <div class="flashing finisher"><span>FINISHER</span></div>
  <div class="flashing danger"><span>DANGER</span></div>
  <div class="flashing losing-it"><span>LOSING IT</span></div>
</body>
</html>
```