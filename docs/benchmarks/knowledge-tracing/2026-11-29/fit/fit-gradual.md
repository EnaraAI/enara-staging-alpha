## Per-skill fit (seeds 1-2 only)

Chosen: shrinkage k = 500, minimum evidence 30 answers (best cross-seed held-out AUC).

| k | nMin | held-out AUC | log-lik / answer |
|---|---|---:|---:|
| defaults |  | 0.7183 | -0.6022 |
| 20 | 30 | 0.7192 | -0.5780 |
| 20 | 100 | 0.7192 | -0.5782 |
| 20 | 300 | 0.7177 | -0.5846 |
| 50 | 30 | 0.7195 | -0.5779 |
| 50 | 100 | 0.7195 | -0.5781 |
| 50 | 300 | 0.7179 | -0.5846 |
| 100 | 30 | 0.7203 | -0.5778 |
| 100 | 100 | 0.7203 | -0.5780 |
| 100 | 300 | 0.7186 | -0.5845 |
| 200 | 30 | 0.7211 | -0.5786 |
| 200 | 100 | 0.7210 | -0.5788 |
| 200 | 300 | 0.7195 | -0.5848 |
| 500 | 30 | 0.7211 | -0.5823 |
| 500 | 100 | 0.7211 | -0.5824 |
| 500 | 300 | 0.7202 | -0.5869 |

| Skill | answers | L0 | T | S | H (days) |
|---|---:|---:|---:|---:|---:|
| ar-l1.fail | 1148 | 0.3219 | 0.2184 | 0.1 | 28.2464 |
| ar-l1.inna-sisters | 556 | 0.2921 | 0.1895 | 0.1 | 19.1098 |
| ar-l1.kana-sisters | 1171 | 0.2 | 0.3102 | 0.1 | 7 |
| ar-l1.maful-bih | 526 | 0.2256 | 0.1525 | 0.1 | 18.7914 |
| ar-l1.main-idea | 863 | 0.2633 | 0.1649 | 0.081 | 3.9925 |
| ar-l1.mubtada-khabar-identify | 475 | 0.2487 | 0.2462 | 0.1 | 12.1154 |
| ar-l1.mubtada-khabar-produce | 738 | 0.1702 | 0.2013 | 0.1 | 25.1817 |
| ar-l1.mudari-cases | 1163 | 0.2699 | 0.1717 | 0.1 | 28.3298 |
| ar-l1.naat | 382 | 0.3083 | 0.1346 | 0.087 | 11.5476 |
| ar-l1.number | 411 | 0.2 | 0.1767 | 0.0959 | 17.3765 |
| ar-l1.pronouns | 750 | 0.26 | 0.148 | 0.1 | 8.8 |
| ar-l1.singular-dual-plural | 1177 | 0.2702 | 0.2193 | 0.1 | 23.1425 |
| en-efl.comparatives | 539 | 0.1741 | 0.1532 | 0.0844 | 22.8224 |
| en-efl.countable-uncountable | 970 | 0.3155 | 0.2122 | 0.1 | 16.2381 |
| en-efl.going-to-future | 874 | 0.2636 | 0.1652 | 0.1 | 4.4556 |
| en-efl.modals-can-should | 452 | 0.1644 | 0.1807 | 0.0858 | 17.9202 |
| en-efl.past-simple-irregular-produce | 592 | 0.2 | 0.1922 | 0.0837 | 23.5348 |
| en-efl.past-simple-irregular-recognise | 1034 | 0.2674 | 0.2146 | 0.1 | 16.4368 |
| en-efl.past-simple-regular | 583 | 0.2538 | 0.1915 | 0.1 | 19.3813 |
| en-efl.prepositions-time | 1229 | 0.1289 | 0.2688 | 0.0936 | 28.6799 |
| en-efl.present-continuous | 479 | 0.3223 | 0.1832 | 0.1 | 13.8498 |
| en-efl.present-perfect-intro | 768 | 0.2606 | 0.2438 | 0.0709 | 4.5773 |
| en-efl.present-simple | 504 | 0.1749 | 0.1853 | 0.0849 | 22.3108 |
| en-efl.question-forms | 1336 | 0.2364 | 0.2237 | 0.1 | 9.5468 |
| math.decimals-fractions | 1018 | 0.1665 | 0.3012 | 0.1 | 4.8205 |
| math.equations-one-step | 283 | 0.2 | 0.1858 | 0.0892 | 7.1807 |
| math.equations-two-step | 597 | 0.2544 | 0.2293 | 0.1 | 4.415 |
| math.fractions-add-subtract | 1187 | 0.2352 | 0.188 | 0.1 | 23.1832 |
| math.fractions-compare | 1401 | 0.2 | 0.2253 | 0.1 | 5.526 |
| math.fractions-divide | 591 | 0.2135 | 0.1921 | 0.1 | 23.522 |
| math.fractions-equivalent | 652 | 0.1434 | 0.1962 | 0.1 | 14.9236 |
| math.fractions-multiply | 1364 | 0.1634 | 0.2738 | 0.1 | 7 |
| math.percentages | 697 | 0.2582 | 0.199 | 0.1 | 4.2341 |
| math.proportion | 333 | 0.22 | 0.168 | 0.088 | 8.3992 |
| math.ratio | 354 | 0.1793 | 0.1984 | 0.1 | 16.534 |
| math.unit-rate | 883 | 0.2638 | 0.1511 | 0.1 | 21.6847 |
| sci-physics.acceleration | 592 | 0.2 | 0.1922 | 0.1 | 23.5348 |
| sci-physics.balanced-unbalanced | 540 | 0.1156 | 0.1883 | 0.1 | 22.8365 |
| sci-physics.distance-displacement | 460 | 0.2 | 0.1815 | 0.1 | 21.6146 |
| sci-physics.distance-time-graphs | 1196 | 0.2176 | 0.2675 | 0.1 | 3.6504 |
| sci-physics.forces-push-pull | 1095 | 0.0884 | 0.2167 | 0.1 | 27.9389 |
| sci-physics.friction | 408 | 0.1551 | 0.1764 | 0.1 | 13.2907 |
| sci-physics.newton-first-law | 1023 | 0.116 | 0.2595 | 0.1 | 27.4869 |
| sci-physics.newton-second-law | 505 | 0.2 | 0.1854 | 0.1 | 14.0348 |
| sci-physics.newton-third-law | 737 | 0.2596 | 0.2013 | 0.1 | 5.0637 |
| sci-physics.speed-time-graphs | 1398 | 0.1632 | 0.2252 | 0.1 | 4.6062 |
| sci-physics.speed-velocity | 709 | 0.3026 | 0.1997 | 0.1 | 4.6543 |
| sci-physics.weight-mass | 697 | 0.2582 | 0.2383 | 0.1 | 4.2341 |