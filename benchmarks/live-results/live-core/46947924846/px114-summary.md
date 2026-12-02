### PX-114 paired projection trial (live)

- model: gemini-3.8-flash (live: true)
- tasks x repeats x arms: 30 x 1 x 3, 90 runs made
- spend: $4.1110 of $10.00, 90 calls
- procedural vs direct: 30 pairs, accuracy delta 0.000 [0.000, 0.000], tokens delta -5500 [-20080, 6281], verdict Inconclusive
- exec_only vs direct: 30 pairs, accuracy delta -0.733 [-0.867, -0.567], tokens delta -74198 [-89261, -61550], verdict Worse
- exec_only vs procedural: 30 pairs, accuracy delta -0.733 [-0.867, -0.567], tokens delta -68698 [-78138, -58684], verdict Worse
- recommendation: exec_only is WORSE than today's default under the stated rule; the default stays as it is.
